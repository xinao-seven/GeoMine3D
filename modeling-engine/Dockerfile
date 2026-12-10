FROM python:3.12.11-slim-bookworm

# VTK/PyVista 在无显示环境下需要的最小运行库。
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgl1 libglx-mesa0 libxrender1 libxext6 libgomp1 \
        libxkbcommon0 libsm6 libice6 \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MODELING_ENGINE_THESIS=/opt/modeling-engine/vendor/thesis

WORKDIR /opt/modeling-engine

# requirements.lock.txt 是实测 model_env 的 pip freeze 运行闭包子集。
# environment.yml / requirements.txt 仅留档比较。见 docs/ENVIRONMENT.md。
COPY requirements.lock.txt ./
RUN pip install --no-cache-dir -r requirements.lock.txt

# 管线代码为 E:/thesis 的冻结副本（vendor/provenance.json 记录提交与逐文件 SHA-256）。
COPY gpr_engine ./gpr_engine
COPY run_engine.py ./
COPY assets ./assets
COPY vendor ./vendor
COPY examples ./examples

# 运行期只读挂载任务目录与输出目录：
#   docker run --rm -v <task>:/task:ro -v <out>:/out <image> --input /task --out /out
ENTRYPOINT ["python", "-B", "/opt/modeling-engine/run_engine.py"]
