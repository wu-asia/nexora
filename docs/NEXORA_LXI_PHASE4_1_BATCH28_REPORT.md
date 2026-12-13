# NEXORA LXI 迁移 Phase 4.1 — BATCH28 报告

## C3 八个部署文件精确暂存与 Git 执行权限设置

- **批次**：BATCH28
- **日期**：2026-12-13 12:30 GMT+8
- **性质**：**精确 git add + 索引执行位设置** — 未 commit、未 push、未修改文件内容
- **最终结论**：**PASS** — 8 文件精确暂存，3×100755 + 5×100644，全部验证通过

---

## 〇、执行前门禁（任务三）

| 项 | 结果 |
|---|---|
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` ✅ |
| 分支 | `feature/feedback-support-system` ✅ |
| 暂存区 | 0 ✅ |
| 执行前索引 tree | `483d161239c90c4b9eb85cfef9089a43b96682d7`（等于 HEAD tree）✅ |
| 未暂存源码差异 | 空 ✅ |
| `deploy/` 索引路径数 | 0 ✅ |
| `git status --short` | 仅 `?? deploy/`、`?? docs/` ✅ |
| `core.filemode` | `false`（确认需显式 `--chmod=+x`）✅ |
| 8 目标文件存在 | 全部存在，`deploy/` 目录实际文件数 = **8**，无额外文件 ✅ |
| 三脚本磁盘权限 | `backup.py`/`restore.sh`/`smoke-test.sh` 均 `755 -rwxr-xr-x` ✅ |
| 其余 5 文件磁盘权限 | `644 -rw-r--r--` ✅ |
| `env.production.example` | `IP_SALT=<32-byte-hex-1>`、`FORM_SECRET=<32-byte-hex-2>`、`ADMIN_TOKEN=`、`RESEND_API_KEY=`；≥32 位连续字母数字 **0 命中**；私钥/Bearer **0 命中** → 无真实密钥 ✅ |

8 文件执行前 SHA256（与 BATCH27 记录逐一一致）：

```
5bb1f3e1  deploy/README.md
50f1cc1a  deploy/backup.py
637f1c08  deploy/env.production.example
4e56b9c7  deploy/nexora-api.service
718b2e12  deploy/nexora-backup.service
27ff9b72  deploy/nexora-backup.timer
38488c89  deploy/restore.sh
edbe10d2  deploy/smoke-test.sh
```

任一不符即停止的条件**未触发**。

---

## 一、唯一两组写操作

1. `git add -- deploy/README.md deploy/backup.py deploy/env.production.example deploy/nexora-api.service deploy/nexora-backup.service deploy/nexora-backup.timer deploy/restore.sh deploy/smoke-test.sh`
   - **显式 8 路径**，未使用 `git add .` / `git add -A` / 通配 / 目录；exit **0**。
   - 因 `core.filemode=false`，add 后 8 文件初始 mode 均为 `100644`（已实测确认）。
2. `git update-index --chmod=+x deploy/backup.py deploy/restore.sh deploy/smoke-test.sh`
   - 仅对 3 个脚本设置索引执行位；exit **0**。
   - 未执行 `chmod`（磁盘权限未动），未对其他 5 文件设置执行位。

未执行 commit / push / merge / reset / checkout / clean；未运行任何脚本。

---

## 二、暂存路径与 Git mode（任务五.1–3）

| # | 路径 | 类型 | Git mode | 索引 blob SHA（完整） | 暂存内容 SHA256 |
|---:|---|---|---|---|---|
| 1 | `deploy/README.md` | A | `100644` | `6fc7d2cffab20795797d8740b54a21614cafdcc7` | `5bb1f3e1738db625655cc82448818763f28c10ca0674b5b33d9ea368f0768870` |
| 2 | `deploy/backup.py` | A | **`100755`** | `fddec606e608e3d05486c8f6e358c5b0a420816d` | `50f1cc1a193d4f2f40848c297e20c41fa16745769057effcab387d8bc3999ace` |
| 3 | `deploy/env.production.example` | A | `100644` | `ea2fa6450f085c08a23632aec79d3f2ba1c0f9ea` | `637f1c081f6ede8187f897c01930c0547f52f0ec84f4ca0e2cb3feef6d3d807e` |
| 4 | `deploy/nexora-api.service` | A | `100644` | `97284f7638eb5afcffd35cfd40d79822cd3978aa` | `4e56b9c717ad85e1c594994612f7b15dd0f72b7ed8611335eaa2ae665d1fa152` |
| 5 | `deploy/nexora-backup.service` | A | `100644` | `cfbc4eb85946cdb4c622d3660107f66467368b03` | `718b2e1277833cb18cfb42be9d96b51bb9bf648b017203986a34f63fab4dfde0` |
| 6 | `deploy/nexora-backup.timer` | A | `100644` | `38542cd21277147c90078299ef87a3550e9c39cb` | `27ff9b723d8d29ab0106ab43ab5b319ca21887a6ad394936f64570f895d9569b` |
| 7 | `deploy/restore.sh` | A | **`100755`** | `4b99dd0bd2005ee0d58b879206b0a4719b062fd8` | `38488c89e1075a1a148533dfd60a3d955183c4b811f044bc3e2b4041ef6176bc` |
| 8 | `deploy/smoke-test.sh` | A | **`100755`** | `dc45d29374a6f16f3223bf115bd122ceffd12f43` | `edbe10d24f3674d208723fff102c616db81dee8cb48c15babd355f1d43535889` |

- 类型：**8 A + 0 M**，全部为新增。
- mode 统计：**3 × `100755` + 5 × `100644`**，与授权清单逐一一致。
- 暂存路径数：**恰好 8**；`deploy/` 以外暂存命中 **0**；`docs/` 暂存命中 **0**。
- 执行后索引 tree：**`72b337f562fef67adb4479f8657d550cc5f6d3d0`**（执行前 `483d1612…`）。
- 暂存 diff stat：**8 files changed, 546 insertions(+)**，0 deletions。

---

## 三、验证结果（任务五）

| # | 验证项 | 结果 |
|---:|---|---|
| 1 | `git diff --cached --check` | **exit 0** ✅ |
| 2 | `git ls-files -s deploy/` mode | 3×`100755`（backup.py / restore.sh / smoke-test.sh）+ 5×`100644` ✅ |
| 3 | 暂存路径 | 恰好 8，均为 `deploy/*`，无 `.env` / 数据库 / 备份 / `node_modules` / `docs/` ✅ |
| 4 | 暂存内容 vs BATCH27 审查版本 | 8 个文件的**暂存 blob 内容 SHA256 与 BATCH27 记录逐一相同**（见上表）；`smoke-test.sh` = `edbe10d2…` ✅ |
| 5 | 文件哈希 / blob | 工作区 `sha256sum -c` **8/8 OK**；每文件 `git hash-object` == 索引 blob SHA（8/8 OK）✅ |
| 6 | HEAD | `94030f9a542a79925134f8581b3639cf365a9bef`，**未变** ✅ |
| 7 | 未暂存源码修改 | `git diff --name-only` = **0** ✅ |
| 8 | C4 报告 | `docs/` 未跟踪文件仍 **39** 个，暂存 **0**；本报告未进入暂存区 ✅ |

`git status --short` 终态：

```
A  deploy/README.md
A  deploy/backup.py
A  deploy/env.production.example
A  deploy/nexora-api.service
A  deploy/nexora-backup.service
A  deploy/nexora-backup.timer
A  deploy/restore.sh
A  deploy/smoke-test.sh
?? docs/
```

---

## 四、禁止项遵守情况

| 禁止项 | 是否发生 |
|---|---|
| `git commit` / `push` / `merge` | ❌ 未发生 |
| 运行部署 / 备份 / 恢复 / smoke-test 脚本 | ❌ 未发生 |
| 访问 LXI / Cloudflare / DNS / Resend | ❌ 未发生 |
| 修改生产 `.env` / 数据库 | ❌ 未发生 |
| 修改 8 个目标文件内容 | ❌ 未发生（`sha256sum -c` 8/8 OK） |
| 暂存其他文件 | ❌ 未发生（`deploy/` 外 0 命中） |
| `chmod`（磁盘权限） | ❌ 未发生（仅索引 `--chmod=+x`） |

---

## 五、结论与下一步

**PASS**：C3 的 8 个部署文件已按授权精确暂存，3 个脚本的 Git 索引执行位正确设置为 `100755`，其余 5 个为 `100644`；HEAD 未变，暂存区无越界内容，等待审核。

下一步（需单独授权）：C3 提交前最终审查，或本地 `git commit`（message 待授权指定）。**本批不包含提交**。

已停止，等待审核与下一步授权。
