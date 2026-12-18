# CubeNet 与 Pharos-Monitor 部署手册

AWS 私网部署 · 2026-12-18 · [代码版本 8bd9838](https://github.com/lyman-dplabs/monitoring-dashboards/tree/8bd9838921d059a55ccd71c5fe66db3d468c4b50)

## 01　部署范围与资源

CubeNet 在 AWS 私网部署 Web 服务、定时采集任务和 PostgreSQL，复用现有 Prometheus 与 Grafana。Pharos-Monitor 独立接入，见第 7 节。

| 组件 | 初始规格 | 运行参数 |
| --- | --- | --- |
| PostgreSQL 16 | 2 vCPU、4 GiB、50 GiB gp3 | 保留 30 天，启用自动备份和存储自动扩容 |
| Web 与采集任务 | 合计 1 vCPU、2 GiB | 共用镜像，Web 常驻，采集周期 60 秒 |
| 节点探针 | Python 3、iproute2 | 与节点进程共享网络命名空间 |

### 网络访问矩阵

| 来源 | 目标 | 协议与访问范围 |
| --- | --- | --- |
| 采集任务 | 观测节点 | SSH / TCP 22 或已批准的 SSH 入口，仅允许执行探针 |
| 节点探针 | 本机查询接口 | HTTP POST `127.0.0.1:48080/api/query` |
| Web、采集任务、Grafana | PostgreSQL | TCP 5432，TLS 证书校验 |
| Prometheus | Web 私网指标入口 | GET `/metrics`，后端 TCP 14516，抓取间隔 15 秒 |
| 授权用户 | 拓扑站点 | HTTPS 443，独立域名根路径，网关统一认证 |

Web 后端仅允许网关和抓取端访问。用户入口禁用 `/metrics`。示例使用宿主机回环绑定，远程抓取经私网反向代理接入。

## 02　PostgreSQL 初始化

新建空库 `cubenet`。管理员在目标库创建角色，通过密钥管理系统或 `\password` 设置凭据。历史数据迁移不在本次初始化范围内。

```sql
CREATE ROLE cube_writer LOGIN;
CREATE ROLE cube_web LOGIN;
CREATE ROLE cube_grafana LOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO cube_writer, cube_web, cube_grafana;
```

配置迁移账号的 libpq 连接参数，确认 `search_path` 首选 `public`。以下命令在仓库根目录执行。

```sh
psql -v ON_ERROR_STOP=1 -1 -f cubenet/schema.sql
psql -v ON_ERROR_STOP=1 <<'SQL'
GRANT SELECT, INSERT, DELETE ON snapshots, latency, attempts TO cube_writer;
GRANT SELECT ON snapshots, latency, attempts TO cube_web;
GRANT SELECT ON latency TO cube_grafana;
SQL
```

## 03　观测节点配置

在各观测节点安装探针，以采集账号执行身份校验。该账号须能访问本机查询接口并执行 `ss -HtinO state established`。

```sh
sudo install -o root -g root -m 0755 cubenet/probe.py /usr/local/bin/cubenet-probe
/usr/local/bin/cubenet-probe | python3 -c 'import base64,gzip,json,sys; print(json.loads(gzip.decompress(base64.b64decode(sys.stdin.buffer.read())))["own"][:16])'
```

将输出的 16 位十六进制摘要与资产清单核对，写入第 4 节的 `inventory.json`。节点与采集器时钟偏差不得超过 120 秒。

在采集账号的 `authorized_keys` 中配置专用公钥及强制命令。

```text
restrict,command="/usr/local/bin/cubenet-probe" ssh-ed25519 REPLACE_WITH_COLLECTOR_PUBLIC_KEY
```

采集主机的 `/etc/monitoring/ssh/` 存放 SSH 配置、私钥及已核验的 `known_hosts`。为每个别名配置 HostName、User、IdentityFile 和 IdentitiesOnly yes。IdentityFile 使用容器内路径 `/home/monitor/.ssh/`。

## 04　镜像构建与服务发布

### 发布参数

在流水线工作副本中替换以下地址。真实资产、凭据与运行时配置由私有环境管理。

| 文件 | 占位值 | 目标值 |
| --- | --- | --- |
| `cubenet/web/index.html` | `https://grafana.example.invalid` | Grafana 访问地址 |
| `cubenet/dashboard.json` | `https://topology.example.invalid/`（两处） | 拓扑站点根地址 |

```sh
export IMAGE=monitoring-map:$(git rev-parse --short HEAD)
docker build -t "$IMAGE" cubenet
```

### 运行时配置

观测点清单 `/etc/monitoring/inventory.json` 示例。每个观测点使用唯一身份摘要，host 对应 SSH 别名。

```json
{"R1":{"host":"observer-one","id":"0123456789abcdef","region":"Region A","role":"RPC"}}
```

`/etc/monitoring/web.env` 与 `/etc/monitoring/collector.env` 共用以下参数。替换数据库域名，`OBSERVERS` 填写清单全部键名，以英文逗号分隔，不含空格。

```text
PGHOST=db.example.invalid
PGPORT=5432
PGDATABASE=cubenet
PGSSLMODE=verify-full
PGSSLROOTCERT=/run/db/ca.pem
PGPASSFILE=/run/db/pgpass
OBSERVERS=R1
```

| 文件 | 专用变量 | 宿主机密钥目录 |
| --- | --- | --- |
| web.env | `PGUSER=cube_web` | `/etc/monitoring/web-db/` |
| collector.env | `PGUSER=cube_writer` 和 `INVENTORY=/run/inventory.json`，各占一行 | `/etc/monitoring/writer-db/` |

两个密钥目录分别提供 `ca.pem` 和对应账号的 `pgpass`。容器 UID 为 10001，须可读取挂载文件。`pgpass` 属主为该 UID，权限 0600。

### 服务与调度

```sh
docker run -d --name topology-web --restart unless-stopped \
  --env-file /etc/monitoring/web.env -v /etc/monitoring/web-db:/run/db:ro \
  -p 127.0.0.1:14516:14516 "$IMAGE"

docker run --rm --name topology-collector \
  --env-file /etc/monitoring/collector.env -v /etc/monitoring/writer-db:/run/db:ro \
  -v /etc/monitoring/ssh:/home/monitor/.ssh:ro \
  -v /etc/monitoring/inventory.json:/run/inventory.json:ro "$IMAGE" python relay.py
```

Web 以常驻容器运行。采集任务单次执行成功后，按 60 秒周期调度第二条命令，禁止并发重叠。调度器显式指定已验证的镜像摘要。

## 05　监控平台接入

1. **Prometheus**　将 `cubenet/prometheus.yml` 中的任务合并至 `scrape_configs`，保留任务名 `cubenet`。将目标替换为 Web 私网指标入口，按代理配置协议及认证。执行 `promtool check config` 校验完整配置后重载。
2. **Grafana 数据源**　使用 `cube_grafana` 只读账号连接 `cubenet`，启用 TLS 校验。将 `cubenet/dashboard.json` 中的 `cubenet-pg` 与 `cubenet-prom` 分别替换为 PostgreSQL、Prometheus 数据源 UID。
3. **看板发布**　导出同 UID 的现有看板，导入新版本至受限目录。动态图通过看板链接独立访问。

## 06　验收与回滚

在 Web 宿主机检查接口，连续观察至少两个采集周期。

```sh
curl -fsS http://127.0.0.1:14516/api/snapshots
curl -fsS http://127.0.0.1:14516/metrics
```

| 验收项 | 通过标准 |
| --- | --- |
| `up{job="cubenet"}` | 值为 1 |
| `time() - cubenet_snapshot_timestamp_seconds` | 小于 180 秒，快照时间持续更新 |
| `cubenet_observer_up` | 序列数与观测点清单一致，各项均为 1 |
| 拓扑与时延 | 拓扑可访问，实测节点对可查询历史趋势，缺失时延保留为空 |
| 访问控制 | 匿名请求被拒绝，用户入口无法访问指标接口 |

**容量复核**　按每分钟 1 份快照、每份 1,000 条实测链路估算，30 天约 4,320 万条时延记录。运行 24 小时后依据实际增量复核存储容量，计入索引、WAL 与维护空间。采集器在每个 UTC 整点后的 90 秒内执行过期清理，停采期间暂停清理。

```sql
SELECT pg_size_pretty(pg_database_size(current_database()));
SELECT count(*) AS snapshots, avg(octet_length(body)) AS mean_bytes FROM snapshots;
SELECT pg_size_pretty(pg_total_relation_size('latency'));
```

**回滚**　验收通过前保留原环境。回滚时停用新采集任务，恢复原镜像、代理路由、抓取配置及看板，复核数据持续更新。保留数据库及备份。

## 07　Pharos-Monitor 接入

现有 Prometheus 指标满足要求时，直接导入以下看板并选择同一数据源。沿用原看板 UID，更新自动部署路径。

| 看板 | 文件 |
| --- | --- |
| 主机资源 | `Pharos-Monitor/Pharos-Monitor-hosts.json` |
| 运行总览 | `Pharos-Monitor/Pharos-Monitor-overview.json` |

缺少业务指标时，使用 `Pharos-Monitor/federation.yml` 从已有源进行联邦抓取，保留 `honor_labels`。仅补充主机指标时，可使用 `Pharos-Monitor/nodes.yml` 直采。替换私网目标，避免重复采集同一序列。

保留 `backup-production-node`、`backup-shard-progress` 等内部任务名。发布 5 分钟后核对主机数量、资源、分片、RPC、Redis 及告警投递面板，次日复核 24 小时趋势。

## 参考文件

[CubeNet 英文部署说明](https://github.com/lyman-dplabs/monitoring-dashboards/blob/8bd9838921d059a55ccd71c5fe66db3d468c4b50/cubenet/README.md) · [Pharos-Monitor 指标与标签清单](https://github.com/lyman-dplabs/monitoring-dashboards/blob/8bd9838921d059a55ccd71c5fe66db3d468c4b50/Pharos-Monitor/README.md)
