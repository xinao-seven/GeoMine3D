package com.geomine3d.service.bookmark;

/**
 * 图层显示状态。{@code objectCode} 必须在该书签固定的版本内存在且唯一，
 * {@code opacity} 取值 [0,1]。图层状态只影响显示，不参与任何几何计算。
 */
public record LayerState(String objectCode, boolean visible, double opacity) {
}
