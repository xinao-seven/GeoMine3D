package com.geomine3d.domain.preference;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.port.VisualPreferenceRepository;
import com.geomine3d.domain.port.VersionRepository;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.ProjectService;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 个人视觉参数用例（P5-1）。
 *
 * <p>规则：</p>
 * <ul>
 *   <li>配置以“账号 + 模型版本”为唯一键；GET 只读当前认证主体，路径里没有 userId；</li>
 *   <li>未保存过时返回默认值（revision 0），不落库，避免浏览即产生记录；</li>
 *   <li>PUT 必须携带期望 revision；服务端用条件更新原子推进 revision，
 *       过期写入返回 409 REVISION_CONFLICT；</li>
 *   <li>版本必须属于 URL 中的项目，跨项目/跨版本统一 404。</li>
 * </ul>
 */
@Service
public class VisualPreferenceService {

    /** 默认背景色与 SceneManager 的 SCENE_BACKGROUND_COLOR 保持一致。 */
    public static final String DEFAULT_BACKGROUND_COLOR = "#101512";
    public static final String DEFAULT_HOVER_CONTENT = "name";
    public static final Set<String> HOVER_CONTENTS = Set.of("name", "nameType", "nameTypeElevation");
    public static final Set<String> RESERVED_GROUPS = Set.of(
            VisualPreferences.GROUP_REPRESENTATION,
            VisualPreferences.GROUP_SCALAR_COLORING,
            VisualPreferences.GROUP_OPACITY_MAPPING,
            VisualPreferences.GROUP_FEATURE_ANGLE,
            VisualPreferences.GROUP_LABELS,
            VisualPreferences.GROUP_SCALAR_LEGEND,
            VisualPreferences.GROUP_VIEWPORT,
            VisualPreferences.GROUP_ANIMATION);

    private static final double MIN_Z_SCALE = 1.0d;
    private static final double MAX_Z_SCALE = 200.0d;
    private static final double FALLBACK_Z_SCALE = 20.0d;
    /** 单份个人配置的 JSON 上限；预留分组也不应无限膨胀。 */
    private static final int MAX_JSON_BYTES = 64 * 1024;
    private static final Pattern COLOR_HEX = Pattern.compile("^#[0-9a-f]{6}$");

    private final VisualPreferenceRepository repository;
    private final ProjectService projectService;
    private final VersionRepository versionRepository;
    private final Clock clock;
    private final RepresentationValidator representationValidator;
    private final ScalarPreferenceValidator scalarPreferenceValidator;
    private final ViewportPreferenceValidator viewportPreferenceValidator;

    public VisualPreferenceService(VisualPreferenceRepository repository,
                                   ProjectService projectService,
                                   VersionRepository versionRepository,
                                   Clock clock, RepresentationValidator representationValidator,
                                   ScalarPreferenceValidator scalarPreferenceValidator,
                                   ViewportPreferenceValidator viewportPreferenceValidator) {
        this.representationValidator = representationValidator;
        this.scalarPreferenceValidator = scalarPreferenceValidator;
        this.viewportPreferenceValidator = viewportPreferenceValidator;
        this.repository = repository;
        this.projectService = projectService;
        this.versionRepository = versionRepository;
        this.clock = clock;
    }

    /** 读取当前账号在该版本的配置；不存在时返回默认值（revision 0）。 */
    public StoredVisualPreferences get(long projectId, long versionId, long userId) {
        ModelVersion version = requireVersion(projectId, versionId);
        return repository.findByVersionIdAndUserId(projectId, versionId, userId)
                .orElseGet(() -> new StoredVisualPreferences(
                        0L, projectId, versionId, userId, 0L, defaults(version), null, null));
    }

    /**
     * 写入当前账号的配置。
     *
     * @param expectedRevision 前端从 GET/上一次 PUT 拿到的 revision；首次写入为 0
     */
    public StoredVisualPreferences update(long projectId, long versionId, long userId,
                                          long expectedRevision, VisualPreferences incoming) {
        ModelVersion version = requireVersion(projectId, versionId);
        VisualPreferences validated = validate(incoming, version);
        representationValidator.validate(projectId, versionId, validated.reservedGroups().get(VisualPreferences.GROUP_REPRESENTATION));
        scalarPreferenceValidator.validate(projectId, versionId, validated.reservedGroups());
        viewportPreferenceValidator.validate(validated.reservedGroups());
        Instant now = Instant.now(clock);
        Optional<StoredVisualPreferences> existing =
                repository.findByVersionIdAndUserId(projectId, versionId, userId);

        if (existing.isEmpty()) {
            if (expectedRevision != 0L) {
                throw conflict(expectedRevision, 0L);
            }
            // 首次写入直接生成 revision 1，后续 If-Match 从 1 开始。
            StoredVisualPreferences created = new StoredVisualPreferences(
                    0L, projectId, versionId, userId, 1L, validated, now, now);
            return repository.insert(created);
        }

        StoredVisualPreferences current = existing.get();
        if (current.revision() != expectedRevision) {
            throw conflict(expectedRevision, current.revision());
        }
        StoredVisualPreferences next = new StoredVisualPreferences(
                current.id(), projectId, versionId, userId, current.revision() + 1,
                validated, current.createdAt(), now);
        if (!repository.updateIfRevision(current.id(), expectedRevision, next)) {
            // 条件更新失败说明另一个请求刚刚推进了 revision；重新读取当前值回报冲突。
            long actual = repository.findByVersionIdAndUserId(projectId, versionId, userId)
                    .map(StoredVisualPreferences::revision)
                    .orElse(0L);
            throw conflict(expectedRevision, actual);
        }
        return next;
    }

    private ModelVersion requireVersion(long projectId, long versionId) {
        projectService.get(projectId);
        return versionRepository.findByProjectIdAndId(projectId, versionId)
                .orElseThrow(() -> new DomainException(ErrorCode.NOT_FOUND,
                        "版本不存在或不属于该项目",
                        java.util.List.of(new FieldIssue(null, "versionId", null,
                                "属于该项目的版本", Long.toString(versionId), "VERSION_NOT_FOUND"))));
    }

    /** 默认值与设置面板初始状态一致：Z 取版本显示倍率，其余开启。 */
    private static VisualPreferences defaults(ModelVersion version) {
        double z = version.displayZScale();
        if (!Double.isFinite(z) || z < MIN_Z_SCALE || z > MAX_Z_SCALE) {
            z = FALLBACK_Z_SCALE;
        }
        return new VisualPreferences(z, true, DEFAULT_HOVER_CONTENT, true,
                DEFAULT_BACKGROUND_COLOR, true, Map.of());
    }

    private static VisualPreferences validate(VisualPreferences incoming, ModelVersion version) {
        if (incoming == null) {
            throw DomainException.invalid("preferences 必填",
                    java.util.List.of(new FieldIssue(null, "preferences", null,
                            "视觉参数对象", null, "REQUIRED")));
        }

        double z = incoming.displayZScale();
        if (!Double.isFinite(z) || z < MIN_Z_SCALE || z > MAX_Z_SCALE) {
            throw DomainException.invalid("displayZScale 必须在 1..200 之间",
                    java.util.List.of(new FieldIssue(null, "displayZScale", null,
                            "[1,200]", Double.toString(z), "RANGE_INVALID")));
        }

        String content = incoming.hoverLabelContent() == null ? "" : incoming.hoverLabelContent().trim();
        if (!HOVER_CONTENTS.contains(content)) {
            throw DomainException.invalid("hoverLabel.content 必须是 name | nameType | nameTypeElevation",
                    java.util.List.of(new FieldIssue(null, "hoverLabel.content", null,
                            "name|nameType|nameTypeElevation", incoming.hoverLabelContent(), "ENUM_INVALID")));
        }

        String color = incoming.backgroundColor() == null ? "" : incoming.backgroundColor().trim().toLowerCase();
        if (!COLOR_HEX.matcher(color).matches()) {
            throw DomainException.invalid("background.color 必须为 #rrggbb",
                    java.util.List.of(new FieldIssue(null, "background.color", null,
                            "#rrggbb", incoming.backgroundColor(), "FORMAT_INVALID")));
        }

        Map<String, JsonNode> reserved = new LinkedHashMap<>();
        for (Map.Entry<String, JsonNode> entry : incoming.reservedGroups().entrySet()) {
            String key = entry.getKey();
            if (!RESERVED_GROUPS.contains(key)) {
                throw DomainException.invalid("未知的视觉参数分组: " + key,
                        java.util.List.of(new FieldIssue(null, key, null,
                                String.join("|", RESERVED_GROUPS), key, "UNKNOWN_GROUP")));
            }
            JsonNode node = entry.getValue();
            if (node != null && !node.isNull() && !node.isObject()) {
                throw DomainException.invalid(key + " 必须是 JSON 对象",
                        java.util.List.of(new FieldIssue(null, key, null,
                                "object", node.getNodeType().name(), "FORMAT_INVALID")));
            }
            reserved.put(key, node == null ? com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.objectNode() : node);
        }

        VisualPreferences validated = new VisualPreferences(
                z, incoming.hoverLabelEnabled(), content,
                incoming.backgroundEnabled(), color, incoming.gridEnabled(), reserved);
        int size = estimateJsonBytes(validated);
        if (size > MAX_JSON_BYTES) {
            throw DomainException.invalid("视觉参数超过 " + MAX_JSON_BYTES + " 字节上限",
                    java.util.List.of(new FieldIssue(null, "preferences", null,
                            "<= " + MAX_JSON_BYTES + " bytes", size + " bytes", "TOO_LARGE")));
        }
        return validated;
    }

    /** 粗略估算规范化 JSON 大小；预留分组只做数量级保护，不要求精确。 */
    private static int estimateJsonBytes(VisualPreferences preferences) {
        int size = 220;
        for (JsonNode node : preferences.reservedGroups().values()) {
            size += node == null ? 0 : node.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        }
        return size;
    }

    private static DomainException conflict(long expected, long actual) {
        return new DomainException(ErrorCode.REVISION_CONFLICT,
                "视觉参数已被其他窗口更新，请重新加载后再保存",
                java.util.List.of(new FieldIssue(null, "revision", null,
                        Long.toString(actual), Long.toString(expected), "REVISION_CONFLICT")));
    }
}
