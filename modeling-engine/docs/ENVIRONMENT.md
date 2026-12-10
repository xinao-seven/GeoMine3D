# 环境口径（M02 引擎）

## 1. 结论

**逐字节复现以实测 `model_env` 为准。** 镜像依赖锁为
[`requirements.lock.txt`](../requirements.lock.txt)：它是：

```powershell
D:/anaconda/envs/model_env/python.exe -m pip freeze
```

的**运行闭包子集**——保留 numpy / scipy / scikit-learn / pandas / pyvista / vtk /
trimesh / matplotlib / pykrige 等数值与导出依赖及其传递依赖，剔除与 12-04 建模无关的
Web/文档/GPU 包（Django、Flask、openai、xgboost 等，后者会拖入数百 MB 的 CUDA 依赖）
和 Windows 专用 `pywin32`。完整 freeze 与 conda explicit 清单留档在
[`docs/evidence/model-env-pip-freeze.txt`](evidence/model-env-pip-freeze.txt)、
[`docs/evidence/model-env-conda-explicit.txt`](evidence/model-env-conda-explicit.txt)。

`Dockerfile` 显式使用 `python:3.12.11-slim-bookworm` + 该 lock 文件。
`E:/thesis/environment.yml` 与 `requirements.txt` **仅留档比较**，不再用于镜像构建。

## 2. 为什么用 pip lock

`conda list -p D:/anaconda/envs/model_env --explicit` 显示：该环境只有 14 个
conda 包（python、pip、openssl、tk、bzip2、zlib 等运行时库），**数值栈全部是
pypi 包**。因此 `pip freeze` 就是忠实的环境锁；conda 的 win-64 explicit 清单
无法在 Linux 容器里使用。

实测 Python：3.12.11；VTK：9.5.2。

## 3. environment.yml 与实际 model_env 的差异

| 包 | environment.yml | 实测 model_env |
|---|---|---|
| numpy | 2.1.3 | **2.3.3** |
| scipy | 1.16.3 | **1.16.2** |
| pyvista | 0.46.4 | **0.46.3** |
| trimesh | 4.10.1 | **4.11.0** |
| py3dtiles | 12.0.0 | **12.1.1** |
| pykrige | 1.7.3 | **1.7.2** |
| openpyxl | 3.1.5 | **3.1.2** |
| matplotlib | 3.10.8 | **3.10.7** |
| seaborn | 0.13.2 | 未安装 |
| pandas | 2.3.3 | 2.3.3 |
| scikit-learn | 1.8.0 | 1.8.0 |
| scikit-image | 0.26.0 | 0.26.0 |
| joblib / tabulate / ezdxf | 1.5.3 / 0.10.0 / 1.4.4 | 同 |

上一版镜像（`0.1.0`）按 `environment.yml` 安装，容器内与冻结交付出现
~2e-10 m 的数值漂移、hybrid 少 25 个四面体。改用实测 lock 后，镜像内的
Python 3.12.11 与 numpy/scipy/sklearn/vtk 版本已与 `model_env` 完全一致；
但 Linux 容器 vs Windows 产出仍有 **1.99e-10 m** 的 libm/BLAS 平台差异，
hybrid 少 **113** 个四面体（0.0043%）、体积相对差 4.3e-14；容器两次运行本身
72/72 逐字节一致。也就是说，lock 消除了版本差异，但跨 OS 的逐字节复现不可达；
按容差接受，详见 [VERIFICATION.md](VERIFICATION.md) §0/§7。

## 4. 重建镜像

```powershell
docker build -t geomine3d/modeling-engine:0.1.1 modeling-engine
```

若需重新生成 lock：

```powershell
D:/anaconda/envs/model_env/python.exe -m pip freeze > docs/evidence/model-env-pip-freeze.txt
# 从完整 freeze 中保留运行闭包子集（见文件头注释），排除 pywin32 与 Web/GPU 包。
```
