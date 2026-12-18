# U04F2 最小复现包

## 输入与平面

- 壳：`backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid/shells/U04F2_shell.glb`
- 端点工程坐标：A `(37421672.485, 4300144.085)`，B `(37434472.485, 4300144.085)`
- manifest 原点：`x=37428072.48500001, y=4300144.084999999, z=1149.6585127075148`
- 局部切片端点：`A=(-6400.000000007451, 9.313225746154785e-10, 0)`，`B=(12799.99999999255, 9.313225746154785e-10, 0)`
- 单位方向 `(1,0,0)`，左法向 `(0,1,0)`，求交平面沿法向偏移 `+0.001 m`。

## 一键复现

在仓库根目录执行：

```powershell
mvn -q -f backend-java/pom.xml '-Dtest=SectionGoldenTest' '-Dgeomine3d.package=backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid' test
```

Python 侧（使用冻结环境）可执行：

```powershell
D:/anaconda/envs/model_env/python.exe -I backend-java/tools/golden/diagnose_u04f2_segments.py
```

## 预期诊断

GLB 两侧均 212524 三角形；严格 crossing 后 1100 段。Python 链面积（按生成顺序）为：`0, 98668.85875, 49, 127.73885, 0, 153, 0, 61802.48275, 0, 85.32265, 10075.07675`。Java 当前链输出为：`98668.85875, 127.73885, 35, 153, 7, 61802.48275, 7, 85.32265, 10075.07675`，仍有分支遍历复现差异，尚未宣称 Golden 通过。
