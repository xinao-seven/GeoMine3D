package com.geomine3d.geometry.section;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 冻结 Python 参照 _chain_segments（section_service.py:158-197）的忠实直译，Golden Test 对齐用。
 *
 * <p>此类故意不做方向排序、重复段合并、角度选择或 JTS 修正；dict 的插入序由
 * LinkedHashMap 保留，候选列表按 Python append 顺序扫描，确保非流形分支可复现。</p>
 */
public final class SectionChainLiteralPort {
    private static final double TOL = 1e-4;
    private static final double INV_TOL = 1.0 / TOL;

    private SectionChainLiteralPort() {}

    /** Python segments.reshape(-1,2,3) 的一条段；side=0/1 对应端点侧。 */
    public record PortSegment(SectionLine first, SectionLine second) {}
    public record EdgeRef(int segmentIndex, int side) {}
    public record Chain(List<SectionLine> points, List<Integer> segmentIndices) {
        public Chain { points = List.copyOf(points); segmentIndices = List.copyOf(segmentIndices); }
    }

    /** Python _chain_segments 的逐行移植（原行号见每个代码块注释）。 */
    public static List<Chain> chain(List<PortSegment> segments) {
        // Python 162: inv_tol = 1.0 / tol
        double invTol = INV_TOL;

        // Python 164-166:
        // def key(point): return tuple(np.round(point * inv_tol))
        // Java SectionLine 同时保留原始局部 3D 交点；正式壳必须以 x/y/z 建键。
        java.util.function.Function<SectionLine, String> key = point -> {
            if (point.hasSpatialPoint()) {
                return Math.rint(point.x() * invTol) + ":"
                        + Math.rint(point.y() * invTol) + ":"
                        + Math.rint(point.localZ() * invTol);
            }
            return Math.rint(point.s() * invTol) + ":" + Math.rint(point.z() * invTol);
        };

        // Python 167-171: adjacency: dict[key] -> list[(seg_idx, side)]
        Map<String, List<EdgeRef>> adjacency = new LinkedHashMap<>();
        for (int segIdx = 0; segIdx < segments.size(); segIdx++) {
            PortSegment seg = segments.get(segIdx);
            // Python 169: for side in (0, 1)
            for (int side : new int[]{0, 1}) {
                SectionLine point = side == 0 ? seg.first() : seg.second();
                // Python 170: adjacency.setdefault(key(seg[side]), []).append((seg_idx, side))
                adjacency.computeIfAbsent(key.apply(point), ignored -> new ArrayList<>())
                        .add(new EdgeRef(segIdx, side));
            }
        }

        // Python 173: visited = np.zeros(len(segments), dtype=bool)
        boolean[] visited = new boolean[segments.size()];
        // Python 174: loops = []
        List<Chain> loops = new ArrayList<>();

        // Python 175-197: exact outer/inner traversal order.
        for (int start = 0; start < segments.size(); start++) {
            // Python 176-177
            if (visited[start]) continue;
            // Python 178
            visited[start] = true;
            // Python 179
            PortSegment startSegment = segments.get(start);
            List<SectionLine> chain = new ArrayList<>();
            chain.add(startSegment.first());
            chain.add(startSegment.second());
            List<Integer> segmentIndices = new ArrayList<>();
            segmentIndices.add(start);
            // Python 181: while True
            while (true) {
                // Python 182: tail = chain[-1]
                SectionLine tail = chain.get(chain.size() - 1);
                // Python 183-186: candidates = [... if not visited[seg_idx]]
                List<EdgeRef> candidates = new ArrayList<>();
                List<EdgeRef> atTail = adjacency.getOrDefault(key.apply(tail), List.of());
                for (EdgeRef ref : atTail) {
                    if (!visited[ref.segmentIndex()]) candidates.add(ref);
                }
                // Python 187-189
                if (candidates.isEmpty()) break;
                // Python 190: seg_idx, side = candidates[0]
                EdgeRef selected = candidates.get(0);
                // Python 191
                visited[selected.segmentIndex()] = true;
                // Python 192
                PortSegment selectedSegment = segments.get(selected.segmentIndex());
                chain.add(selected.side() == 0 ? selectedSegment.second() : selectedSegment.first());
                segmentIndices.add(selected.segmentIndex());
                // Python 193-194
                if (key.apply(chain.get(chain.size() - 1)).equals(key.apply(chain.get(0)))) break;
            }
            // Python 195-196
            if (chain.size() >= 3) loops.add(new Chain(chain, segmentIndices));
        }
        return loops;
    }
}
