# GeoMine3D 内网部署与恢复

## 首次上线

仅允许受控 IPv4 局域网访问 HTTP 80。HTTP 明文传输密码、令牌和模型，存在窃听与篡改风险。不要在公共网络、路由端口转发或公网入口使用。建议独立 VLAN。使用专属 Windows 账户运行 Docker Desktop 和受保护的 Runner，仓库、日志和备份置于该用户私有的加密磁盘。Docker 管理权限可读取容器配置，禁止向普通用户授予。

1. 在维护窗口暂停其他部署与人工写入。记录当前提交、镜像 ID、卷名、项目数、版本数、活动版本和对象清单。旧版应保持默认容器名、两个命名卷、默认库及应用账户、启用的管理员（默认 admin），原栈完整运行。自定义账户、挂载、前缀、已停机的旧栈先单独核对，不能按空库初始化。预留原数据至少两份副本的空间及上传临时空间。确认 Docker 指向本机，保留原 MySQL 镜像，检查目标 MySQL 小版本不能低于现有数据目录版本。
2. **管理员 PowerShell** 在仓库根目录执行下列命令。将示例网段替换为现场批准的 IPv4 CIDR。检查专用或域网络配置文件、已有宽泛放行规则和组策略。脚本影响主机上相同端口的其他服务，适用于专用部署机。Runner 不执行提权操作。

       .\scripts\configure-firewall.ps1 -Subnet 192.168.50.0/24
       Get-NetFirewallRule -Group GeoMine3D-LAN | Get-NetFirewallAddressFilter

   普通用户可先执行 `powershell.exe -NoProfile -File scripts/test-firewall.ps1` 检查地址范围和 NetSecurity 参数绑定。执行 `(.\scripts\configure-firewall.ps1 -Subnet 192.168.50.0/24 -Preview).RemoteAddress` 可查看本次 HTTP 拒绝规则的两段 IPv4 范围和 IPv6 全范围。预览和测试均不写入规则。

   若旧版曾报地址前缀无效，使用批准的网段重新执行管理员命令，核对组内四条规则，尤其是 `GeoMine other networks` 的三段地址。脚本仅替换 GeoMine3D-LAN 组内旧规则。另行核查组外手工补建规则、历史 HTTP 80 宽泛放行规则及 Docker 转发规则，确认归属后禁用已废弃的放行项，避免误删其他服务规则。组策略由管理员在策略源处理。最后分别从授权网段、其他网段和 IPv6 客户端验证实际访问结果。

3. 用 Runner 同一受限账户执行下列命令。已有部署先独立备份一次并异机保存。新装跳过 Backup。旧栈默认 Docker 项目为 geomine3d-java，新栈为 geomine3d-java-secure，严禁通过删除 .env 或卷来修复启动失败。

       .\scripts\storage.ps1 Backup
       .\start-docker.bat rebuild

   脚本在停机前检查依赖镜像和构建基础镜像，缺失时先拉取。MinIO 与初始化共用固定摘要的 elestio/minio，使用镜像内置的 mc。首次升级会再次停 Web 和 Java，导出 MySQL，再冷备 MySQL 与 MinIO 整卷（包含对象、策略及配置）。校验后恢复到全新命名卷，仅在副本上通过隔离 MySQL 实例轮换 root 和应用密码。替换 MinIO root、桶应用用户、Redis 和 JWT 凭据。保留原 .env 的 ADMIN_USERNAME、MINIO_BUCKET、首屏项目和版本，旧的前端凭据不再读取。运行前核对其他自定义参数并单独迁移。受限 backend-java/.env 持有新配置及卷绑定，后续部署复用并检查绑定。MinIO 初始化建桶、关闭匿名访问并授权专用账户。检查旧自建 MinIO 用户，现场撤销不再使用的账户。禁止打印 docker inspect、完整 compose config 或环境变量。

4. V13 迁移为现有账户增加令牌版本和首次改密标志。首次引导只创建或轮换指定管理员一次。健康检查后脚本关闭引导并重建应用容器。受限目录 backend-java/.recovery/initial-<编号> 保存初始口令，由部署负责人线下交给业主或小黑。先在部署机本机登录对应管理员，修改为至少 12 字符且不超过 72 个 UTF-8 字节的新密码，重新登录，再安全销毁交付文件。旧口令失效。备份、旧环境文件及旧镜像仍须保密。
5. 验证本机 http://127.0.0.1:18080/actuator/health/readiness 返回 UP，首页 http://127.0.0.1/ 返回 200。授权设备访问 http://<主机地址>/workspace/7?version=11（替换成实际项目和版本）。核验非授权端无法访问、内部端口不可达，检查 Docker Desktop 转发和 IPv6。逐项比对原项目、版本、对象、活动指针，实测模型、剖面、沉陷、书签、上传、SSE、退出和改密。
6. 完成恢复演练后保持 dev 分支保护、专属 Runner 和 CD_ENABLED 流程。自动部署重建并探测上述两个 HTTP 地址，输出脱敏摘要，保留 logs/ci-deploy.json。不会自动导入、发布或清卷。首次升级前务必先部署防火墙规则。

## 登录与操作

管理员通过已有 /api/v1/users 创建个人账号。所有用户可读模型与分析并保存个人视觉偏好。浏览者可读本人既有书签。编辑者还可写本人书签、导入模型、提交和重试建模、创建草稿和修改草稿资源。项目管理、发布、回滚、删除版本、沉陷与附属登记、用户管理及审计仅管理员可用。角色全局生效。

JWT_TTL 默认 45m，可设 30m 至 60m。刷新页面需重新登录。退出、改密、账户变更使该用户所有旧令牌失效。登录失败按账户和地址分别累计，5 次和 20 次后递增等待，最长 256 秒。等待期间拒绝的登录不会延长等待，登录成功清除对应账户和地址的计数，15 分钟无失败清零。当前为单 JVM 内存限流，重启后清空。Nginx 覆盖来源地址，现场核验 Docker 转发是否合并客户端来源。管理员手动导入在受控进程中设置 DEMO_ADMIN_PASSWORD 与 MYSQL_PWD，禁止写入命令行、前端或日志。

普通请求上限 144 MiB，认证 16 KiB，只有项目 package-imports 和 package-imports/async 接受 11 GiB 请求。业务包仍限 10 GiB、500 文件，单文件 4 GiB，JSON 64 MiB，暂存 20 分钟，解压放大上限 250 倍（1 MiB 后检查），同时最多两份暂存。预留至少 44 GiB 空间给两个请求的 multipart 和暂存副本，另计数据库、模型和备份。异常会清理暂存目录，进程被强行终止后须检查遗留临时文件。生产错误以状态、错误码和 traceId 排查，关闭接口文档与健康详情。

## 备份、恢复和回退

运行 .\scripts\storage.ps1 Backup 会短暂停写并重启原容器。检查 readiness 后将 .recovery 下返回的快照目录、当前代码版本、对应镜像（含原 MySQL 镜像）及受限配置一并离线加密保存。快照包含 mysql.sql、db.tar、objects.tar、config、mysql.env、storage.env、image 与 SHA-256 清单。校验和只检查损坏，务必只使用可信备份。定期在隔离的同版本 Docker 环境进行实恢复。

恢复前暂停 CD 和人工写入，限制旧端口访问，记录目标快照编号。先另做当前状态的备份，恢复时明确选择目标快照。使用原始升级前备份时会重新轮换，引导文件随之更新。受限账户在仓库根逐条执行，每一步成功后再继续。

    .\scripts\storage.ps1 Backup
    .\start-docker.bat down
    .\scripts\storage.ps1 Restore -Snapshot .\backend-java\.recovery\<快照编号>
    .\start-docker.bat rebuild

旧版配置下，down 只停止五个容器。Restore 核对停机状态、Compose 项目和服务归属，将原容器改名并保留原卷。若只有部分同名容器、仍有运行中的容器或归属不符，先人工核对，禁止强删。新版配置下，down 移除应用栈容器，原数据卷保留。

Restore 将指定快照还原到新卷并切换配置，提示 Restore prepared 时还未完成。此时不要改动 .env 或再次 Restore。rebuild 会核对操作编号和卷绑定，继续启动该快照，最终 HTTP 探针通过后才清除 pending 日志。核验项目、版本和对象与目标快照一致，再恢复写入和 CD。

恢复中断时，若配置已写入，可重新执行 rebuild 继续，或运行 .\scripts\storage.ps1 Rollback 放弃此次恢复。恢复或启动失败时，脚本回退配置并清理本次创建的卷。完整的旧版容器会恢复原名并启动。若恢复前为新版且 down 已移除容器，回退后执行 .\start-docker.bat up 让原卷重新上线。若 Docker 不可用，先恢复引擎，确认无并发操作，再执行 Rollback 并核查服务。

若原栈已不可用，跳过无法执行的 Backup，先离线保存故障卷和配置。首次 rebuild 在最终 HTTP 探针通过前保留受限的 pending 日志。迁移或启动失败时，脚本按本次操作标签移除新容器，恢复原配置和容器名，依次启动旧服务并检查健康，清理本次新建的卷和初始密码。完整快照保留。旧版 .env 下 down 仅停止原容器，保留其元数据。回退会恢复旧版端口，请事先限制网络访问。

首次升级中断时，确认没有其他部署运行后重新执行 rebuild，脚本先回退未完成的迁移。若旧栈健康检查失败，保留受限日志及卷，先修复旧栈再重试。成功切换后旧容器带操作编号保持停止，原数据卷仍在。若必须回旧版，在隔离网络内切回升级前提交、恢复原受限 .env 和旧镜像绑定的原卷，禁止旧版直连已迁移卷或向内网重新开放旧端口。切换后新增的数据需另行对账。不要使用 down -v、volume prune 或清理未跟踪文件。

本地 JVM 开发使用 start.bat 和显式 compose.dev.yml，仅回环映射依赖端口。与生产实例分开运行。开发模式首次创建管理员后执行 .\scripts\storage.ps1 Finalize 并重启，生产脚本自动完成这一步。脚本逻辑可用 powershell -File scripts/test-storage.ps1 检查，该测试模拟 Docker，不能替代真实恢复演练。
