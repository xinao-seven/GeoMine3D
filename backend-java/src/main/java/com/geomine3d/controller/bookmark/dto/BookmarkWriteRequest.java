package com.geomine3d.controller.bookmark.dto;

import com.geomine3d.service.bookmark.BookmarkDraft;
import com.geomine3d.service.bookmark.CameraState;
import com.geomine3d.service.bookmark.LayerState;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.FieldIssue;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.util.List;

/**
 * 书签写入请求（POST/PUT 共用，BREAKDOWN §2.2 P0-6 的 {@code BookmarkWrite}）。
 *
 * <p>{@code modelVersionId} 必填且必须是该项目的 READY 版本；按 §1.2 的 REST 约定，
 * ID 用十进制字符串表示（Jackson 同时接受 JSON 数值）。{@code corridorHalfWidthM} 省略时
 * 默认 300 m，{@code displayZScale} 省略时取目标版本的显示倍率。</p>
 */
public record BookmarkWriteRequest(
        @NotBlank(message = "modelVersionId 必填") String modelVersionId,
        @NotBlank(message = "name 必填") @Size(max = 160, message = "name 不能超过 160 字符") String name,
        @NotNull(message = "a 必填") @Valid Point2View a,
        @NotNull(message = "b 必填") @Valid Point2View b,
        Double corridorHalfWidthM,
        @NotBlank(message = "retainedSide 必填") String retainedSide,
        Double displayZScale,
        @NotNull(message = "camera 必填") @Valid CameraView camera,
        List<@NotNull(message = "layerStates 元素不能为空") @Valid LayerStateView> layerStates
) {

    public BookmarkDraft toDraft() {
        List<LayerState> states = layerStates == null ? List.of() : layerStates.stream()
                .map(state -> new LayerState(state.objectCode(), state.visible(), state.opacity()))
                .toList();
        CameraState cameraState = new CameraState(
                camera.positionM().toDomain(),
                camera.targetM().toDomain(),
                camera.up().toDomain(),
                camera.zoom());
        return new BookmarkDraft(parseVersionId(), name, a.toDomain(), b.toDomain(),
                corridorHalfWidthM, retainedSide, displayZScale, cameraState, states);
    }

    /** 十进制字符串 ID → long；格式错误在 API 边界给出可定位 400。 */
    private Long parseVersionId() {
        try {
            return Long.valueOf(modelVersionId.trim());
        } catch (NumberFormatException e) {
            throw DomainException.invalid("modelVersionId 必须是十进制版本 ID",
                    List.of(new FieldIssue(null, "modelVersionId", null,
                            "十进制版本 ID", modelVersionId, "FORMAT_INVALID")));
        }
    }
}
