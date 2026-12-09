/**
 * 几何算法层（W3/W4 实现）。
 *
 * <p>坐标约定（BREAKDOWN §1.1）：数据库与 REST 只使用项目 CRS 下的真实工程坐标
 * {@code (x,y,z)} 米，z 为真实标高。Three.js 的 Y-up、原点平移与 20× 竖向倍率
 * 全部属于显示变换，不得进入本包的任何计算、结果 DTO 或缓存键。</p>
 */
package com.geomine3d.geometry;
