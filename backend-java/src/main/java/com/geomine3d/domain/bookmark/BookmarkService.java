package com.geomine3d.domain.bookmark;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.common.PageResult;
import com.geomine3d.domain.common.Validators;
import com.geomine3d.domain.identity.AuthenticatedUser;
import com.geomine3d.domain.identity.Role;
import com.geomine3d.domain.port.AssetRepository;
import com.geomine3d.domain.port.BookmarkRepository;
import com.geomine3d.domain.port.VersionRepository;
import com.geomine3d.domain.project.ModelVersion;
import com.geomine3d.domain.project.Project;
import com.geomine3d.domain.project.ProjectService;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * 剖面书签用例（W6-01）。
 *
 * <p>职责与规则：</p>
 * <ul>
 *   <li>书签按项目与模型版本归属；保存时显式固定 {@code modelVersionId}，
 *       只接受属于该项目的 READY 版本，旧书签之后始终读原版本。</li>
 *   <li>个人视图状态：每个账户只能读写自己的书签；ADMIN 可读全部以便审计，
 *       但写操作（PUT/DELETE）仍只作用于自己的书签。</li>
 *   <li>读取时重新校验版本引用；版本已被删除或不再属于该项目时返回可定位的 404，
 *       不静默返回失效书签。</li>
 *   <li>归档项目保留历史引用：旧书签仍可读，但停止新增和修改；自己的书签仍可删除。</li>
 * </ul>
 */
@Service
public class BookmarkService {

    /** 列表上限与项目列表保持一致。 */
    private static final int MAX_PAGE_SIZE = 100;
    /** BREAKDOWN §2.1：走廊半宽默认 300 m。 */
    private static final double DEFAULT_CORRIDOR_HALF_WIDTH_M = 300.0d;
    /** 剖面端点至少相距 1e-6 m（同 §2.1）。 */
    private static final double MIN_ENDPOINT_DISTANCE_M = 1.0e-6d;
    /** 相机 up 必须是单位向量；允许浮点往返的极小误差。 */
    private static final double UNIT_VECTOR_TOLERANCE = 1.0e-6d;
    /** up 与视线方向夹角的 sin 下限；低于该值视为共线。 */
    private static final double COLLINEAR_TOLERANCE = 1.0e-6d;

    private final BookmarkRepository bookmarkRepository;
    private final ProjectService projectService;
    private final VersionRepository versionRepository;
    private final AssetRepository assetRepository;
    private final Clock clock;

    public BookmarkService(BookmarkRepository bookmarkRepository,
                           ProjectService projectService,
                           VersionRepository versionRepository,
                           AssetRepository assetRepository,
                           Clock clock) {
        this.bookmarkRepository = bookmarkRepository;
        this.projectService = projectService;
        this.versionRepository = versionRepository;
        this.assetRepository = assetRepository;
        this.clock = clock;
    }

    public SectionBookmark create(long projectId, AuthenticatedUser actor, BookmarkDraft draft) {
        Project project = projectService.get(projectId);
        requireWritable(project);
        ModelVersion version = requireReadyVersion(projectId, draft.modelVersionId());
        Validated validated = validate(draft, version);
        Instant now = Instant.now(clock);
        SectionBookmark bookmark = new SectionBookmark(
                0L, projectId, version.id(), actor.id(),
                validated.name(), validated.a(), validated.b(),
                validated.corridorHalfWidthM(), validated.retainedSide(), validated.displayZScale(),
                validated.camera(), validated.layerStates(), now, now);
        return bookmarkRepository.insert(bookmark);
    }

    public SectionBookmark get(long projectId, long bookmarkId, AuthenticatedUser actor) {
        projectService.get(projectId);
        SectionBookmark bookmark = requireVisible(projectId, bookmarkId, actor);
        verifyVersionReference(bookmark);
        return bookmark;
    }

    public PageResult<SectionBookmark> list(long projectId, int page, int pageSize,
                                            AuthenticatedUser actor) {
        projectService.get(projectId);
        if (page < 1) {
            throw DomainException.invalid("page 必须 >= 1");
        }
        if (pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
            throw DomainException.invalid("pageSize 必须在 1.." + MAX_PAGE_SIZE + " 之间");
        }
        // ADMIN 审计读取全部；其他角色只看自己的书签。
        Long ownerFilter = actor.role() == Role.ADMIN ? null : actor.id();
        long total = bookmarkRepository.count(projectId, ownerFilter);
        long offset = (long) (page - 1) * pageSize;
        List<SectionBookmark> items = offset >= total
                ? List.of()
                : bookmarkRepository.findPage(projectId, ownerFilter, (int) offset, pageSize);
        // 读取即校验版本引用：任何失效引用都返回可定位错误，避免前端拿到无法恢复的书签。
        items.forEach(this::verifyVersionReference);
        return new PageResult<>(items, page, pageSize, total);
    }

    public SectionBookmark update(long projectId, long bookmarkId, AuthenticatedUser actor,
                                  BookmarkDraft draft) {
        Project project = projectService.get(projectId);
        requireWritable(project);
        SectionBookmark current = requireOwned(projectId, bookmarkId, actor);
        ModelVersion version = requireReadyVersion(projectId, draft.modelVersionId());
        Validated validated = validate(draft, version);
        SectionBookmark updated = new SectionBookmark(
                current.id(), projectId, version.id(), current.ownerId(),
                validated.name(), validated.a(), validated.b(),
                validated.corridorHalfWidthM(), validated.retainedSide(), validated.displayZScale(),
                validated.camera(), validated.layerStates(),
                current.createdAt(), Instant.now(clock));
        if (!bookmarkRepository.update(updated)) {
            // 并发删除：按不存在处理，避免把 500 暴露给前端。
            throw DomainException.notFound("书签不存在或不属于该项目");
        }
        return updated;
    }

    public void delete(long projectId, long bookmarkId, AuthenticatedUser actor) {
        projectService.get(projectId);
        // 归档项目允许删除自己的书签（清理个人视图状态），但 ADMIN 也不能删他人的。
        SectionBookmark current = requireOwned(projectId, bookmarkId, actor);
        bookmarkRepository.deleteById(current.id());
    }

    // ------------------------------------------------------------------
    // 归属与版本引用
    // ------------------------------------------------------------------

    private SectionBookmark requireVisible(long projectId, long bookmarkId, AuthenticatedUser actor) {
        SectionBookmark bookmark = bookmarkRepository.findByProjectIdAndId(projectId, bookmarkId)
                .orElseThrow(() -> DomainException.notFound("书签不存在或不属于该项目"));
        if (actor.role() != Role.ADMIN && bookmark.ownerId() != actor.id()) {
            // 他人书签按不存在处理，避免泄露书签是否存在。
            throw DomainException.notFound("书签不存在或不属于该项目");
        }
        return bookmark;
    }

    private SectionBookmark requireOwned(long projectId, long bookmarkId, AuthenticatedUser actor) {
        SectionBookmark bookmark = bookmarkRepository.findByProjectIdAndId(projectId, bookmarkId)
                .orElseThrow(() -> DomainException.notFound("书签不存在或不属于该项目"));
        if (bookmark.ownerId() != actor.id()) {
            throw DomainException.notFound("书签不存在或不属于该项目");
        }
        return bookmark;
    }

    /**
     * 保存时固定版本：必须显式提供且属于 URL 中的项目，并且是 READY（已密封）版本。
     * 与 W4 分析接口的版本约束一致，避免书签指向仍在编辑的草稿。
     */
    private ModelVersion requireReadyVersion(long projectId, Long versionId) {
        if (versionId == null) {
            throw DomainException.invalid("书签必须显式提供 modelVersionId",
                    List.of(new FieldIssue(null, "modelVersionId", null,
                            "属于该项目的 READY 版本 ID", null, "REQUIRED")));
        }
        ModelVersion version = versionRepository.findByProjectIdAndId(projectId, versionId)
                .orElseThrow(() -> new DomainException(ErrorCode.NOT_FOUND,
                        "模型版本不存在或不属于该项目",
                        List.of(new FieldIssue(null, "modelVersionId", null,
                                "属于该项目的 READY 版本 ID", Long.toString(versionId),
                                "VERSION_NOT_FOUND"))));
        if (version.draft()) {
            throw new DomainException(ErrorCode.VERSION_NOT_READY,
                    "书签只能固定到 READY 版本，版本 " + versionId + " 仍是草稿");
        }
        return version;
    }

    /** 读取时复核历史版本引用；版本被删除/跨项目时给出可定位错误，而不是静默失效。 */
    private void verifyVersionReference(SectionBookmark bookmark) {
        Optional<ModelVersion> version = versionRepository.findByProjectIdAndId(
                bookmark.projectId(), bookmark.modelVersionId());
        if (version.isEmpty()) {
            throw new DomainException(ErrorCode.NOT_FOUND,
                    "书签 " + bookmark.id() + " 引用的模型版本已删除或不属于该项目",
                    List.of(new FieldIssue(null, "modelVersionId", null,
                            "存在且属于该项目的版本",
                            Long.toString(bookmark.modelVersionId()),
                            "VERSION_REFERENCE_MISSING")));
        }
        if (version.get().draft()) {
            throw new DomainException(ErrorCode.VERSION_NOT_READY,
                    "书签 " + bookmark.id() + " 引用的版本不再是 READY 状态");
        }
    }

    private static void requireWritable(Project project) {
        if (project.archived()) {
            throw new DomainException(ErrorCode.PROJECT_ARCHIVED, "项目已归档，停止新增与修改书签");
        }
    }

    // ------------------------------------------------------------------
    // 写入校验
    // ------------------------------------------------------------------

    private Validated validate(BookmarkDraft draft, ModelVersion version) {
        String name = Validators.requireText(draft.name(), "name", 160);

        Point2 a = requirePoint(draft.a(), "a");
        Point2 b = requirePoint(draft.b(), "b");
        double length = Math.hypot(b.x() - a.x(), b.y() - a.y());
        if (!(length > MIN_ENDPOINT_DISTANCE_M) || !Double.isFinite(length)) {
            throw DomainException.invalid("剖面端点 A、B 必须不同且相距至少 1e-6 m",
                    List.of(new FieldIssue(null, "b", null,
                            "与 A 的距离 > 1e-6 m", Double.toString(length), "ENDPOINTS_TOO_CLOSE")));
        }

        double width = draft.corridorHalfWidthM() == null
                ? DEFAULT_CORRIDOR_HALF_WIDTH_M
                : requirePositive(draft.corridorHalfWidthM(), "corridorHalfWidthM");

        RetainedSide side = requireSide(draft.retainedSide());

        // 未指定显示倍率时沿用版本自身的显示倍率；该值只影响显示，不参与几何计算。
        double displayZScale = draft.displayZScale() == null
                ? version.displayZScale()
                : requirePositive(draft.displayZScale(), "displayZScale");

        CameraState camera = requireCamera(draft.camera());
        List<LayerState> layerStates = requireLayerStates(draft.layerStates(), version.id());

        return new Validated(name, a, b, width, side, displayZScale, camera, layerStates);
    }

    private static Point2 requirePoint(Point2 point, String field) {
        if (point == null || !Double.isFinite(point.x()) || !Double.isFinite(point.y())) {
            throw DomainException.invalid("剖面端点 " + field.toUpperCase(Locale.ROOT) + " 必须是有限数值",
                    List.of(new FieldIssue(null, field, null,
                            "有限数值 {x,y}", point == null ? null : point.toString(), "FORMAT_INVALID")));
        }
        return point;
    }

    private static double requirePositive(double value, String field) {
        if (!Double.isFinite(value) || !(value > 0.0d)) {
            throw DomainException.invalid(field + " 必须为有限正数",
                    List.of(new FieldIssue(null, field, null, "> 0",
                            Double.toString(value), "RANGE_INVALID")));
        }
        return value;
    }

    private static RetainedSide requireSide(String value) {
        if (value == null || value.isBlank()) {
            throw DomainException.invalid("retainedSide 必须为 LEFT 或 RIGHT",
                    List.of(new FieldIssue(null, "retainedSide", null, "LEFT|RIGHT", value, "REQUIRED")));
        }
        try {
            return RetainedSide.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw DomainException.invalid("retainedSide 必须为 LEFT 或 RIGHT",
                    List.of(new FieldIssue(null, "retainedSide", null, "LEFT|RIGHT", value,
                            "ENUM_INVALID")));
        }
    }

    /** 相机校验：位置与目标不重合、up 为单位向量且不与视线共线、zoom 为正。 */
    private static CameraState requireCamera(CameraState camera) {
        if (camera == null) {
            throw DomainException.invalid("camera 必填",
                    List.of(new FieldIssue(null, "camera", null, "相机位姿", null, "REQUIRED")));
        }
        requirePoint3(camera.positionM(), "camera.positionM");
        requirePoint3(camera.targetM(), "camera.targetM");
        requirePoint3(camera.up(), "camera.up");
        if (!(camera.zoom() > 0.0d) || !Double.isFinite(camera.zoom())) {
            throw DomainException.invalid("camera.zoom 必须为有限正数",
                    List.of(new FieldIssue(null, "camera.zoom", null, "> 0",
                            Double.toString(camera.zoom()), "RANGE_INVALID")));
        }

        double vx = camera.targetM().x() - camera.positionM().x();
        double vy = camera.targetM().y() - camera.positionM().y();
        double vz = camera.targetM().z() - camera.positionM().z();
        double viewLength = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (!(viewLength > 0.0d) || !Double.isFinite(viewLength)) {
            throw DomainException.invalid("camera.positionM 与 camera.targetM 不能重合",
                    List.of(new FieldIssue(null, "camera.targetM", null,
                            "与 positionM 不同", camera.targetM().toString(),
                            "CAMERA_POSITION_TARGET_COINCIDENT")));
        }

        double upLength = Math.sqrt(camera.up().x() * camera.up().x()
                + camera.up().y() * camera.up().y() + camera.up().z() * camera.up().z());
        if (!Double.isFinite(upLength) || Math.abs(upLength - 1.0d) > UNIT_VECTOR_TOLERANCE) {
            throw DomainException.invalid("camera.up 必须是单位向量",
                    List.of(new FieldIssue(null, "camera.up", null, "|up| = 1",
                            Double.toString(upLength), "CAMERA_UP_NOT_UNIT")));
        }

        // 视线方向与 up 的叉积长度 = sin(夹角)；接近 0 表示共线，无法构造相机基。
        double cx = vy * camera.up().z() - vz * camera.up().y();
        double cy = vz * camera.up().x() - vx * camera.up().z();
        double cz = vx * camera.up().y() - vy * camera.up().x();
        double sin = Math.sqrt(cx * cx + cy * cy + cz * cz) / (viewLength * upLength);
        if (!(sin > COLLINEAR_TOLERANCE)) {
            throw DomainException.invalid("camera.up 不能与视线方向共线",
                    List.of(new FieldIssue(null, "camera.up", null,
                            "与视线方向不共线", Double.toString(sin), "CAMERA_UP_COLLINEAR")));
        }
        return camera;
    }

    private static void requirePoint3(Point3 point, String field) {
        if (point == null || !Double.isFinite(point.x()) || !Double.isFinite(point.y())
                || !Double.isFinite(point.z())) {
            throw DomainException.invalid(field + " 必须是有限数值",
                    List.of(new FieldIssue(null, field, null, "有限数值 {x,y,z}",
                            point == null ? null : point.toString(), "FORMAT_INVALID")));
        }
    }

    /**
     * 图层状态：objectCode 必须在该版本资产中存在且列表内唯一，不透明度在 [0,1]。
     * 图层状态只影响显示，允许为空列表（表示恢复时不改图层）。
     */
    private List<LayerState> requireLayerStates(List<LayerState> layerStates, long versionId) {
        if (layerStates == null || layerStates.isEmpty()) {
            return List.of();
        }
        List<LayerState> normalized = new ArrayList<>(layerStates.size());
        Set<String> seen = new HashSet<>();
        for (int i = 0; i < layerStates.size(); i++) {
            LayerState state = layerStates.get(i);
            String field = "layerStates[" + i + "]";
            if (state == null) {
                throw DomainException.invalid(field + " 不能为空",
                        List.of(new FieldIssue(null, field, null, "图层状态对象", null, "REQUIRED")));
            }
            String code;
            try {
                code = Validators.requireAssetCode(state.objectCode());
            } catch (DomainException e) {
                // 复用资产编码格式规则，但把字段路径改到 layerStates[i].objectCode 便于前端定位。
                throw DomainException.invalid(field + ".objectCode 格式不合法",
                        List.of(new FieldIssue(null, field + ".objectCode", null,
                                "[A-Za-z0-9][A-Za-z0-9_.-]{0,63}",
                                state.objectCode(), "FORMAT_INVALID")));
            }
            if (!seen.add(code)) {
                throw DomainException.invalid("layerStates 中 objectCode 不能重复: " + code,
                        List.of(new FieldIssue(code, field + ".objectCode", null,
                                "版本内唯一的 objectCode", code, "DUPLICATE_OBJECT_CODE")));
            }
            if (!assetRepository.existsByVersionIdAndCode(versionId, code)) {
                throw DomainException.invalid("图层 " + code + " 不存在于指定版本",
                        List.of(new FieldIssue(code, field + ".objectCode", null,
                                "指定版本内存在的资产编码", code, "OBJECT_NOT_FOUND")));
            }
            if (!Double.isFinite(state.opacity()) || state.opacity() < 0.0d || state.opacity() > 1.0d) {
                throw DomainException.invalid(field + ".opacity 必须在 [0,1] 内",
                        List.of(new FieldIssue(code, field + ".opacity", null, "[0,1]",
                                Double.toString(state.opacity()), "RANGE_INVALID")));
            }
            normalized.add(new LayerState(code, state.visible(), state.opacity()));
        }
        return List.copyOf(normalized);
    }

    /** 校验后的写入值，供 create/update 复用。 */
    private record Validated(String name, Point2 a, Point2 b, double corridorHalfWidthM,
                             RetainedSide retainedSide, double displayZScale,
                             CameraState camera, List<LayerState> layerStates) {
    }
}
