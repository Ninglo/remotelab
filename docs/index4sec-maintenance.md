# index4sec 维护与发布

`product/index4sec` 是 index4sec 的产品主线。125 上的本地 Git 仓库维护这条分支，原私有 RemoteLab 仓库保留同名分支。通用更新按需从上游合入，在 125 上独立验证和发布。

- 维护工作区为 `/opt/security-index/source`，本机权威仓库为 `/opt/security-index/git/remotelab.git`。
- 通过现有主机运维入口提交并推送到本机 `origin`。需要备份或分享时，从已获原私有仓库权限的运维环境同步同名分支，保留提交历史。
- 运行参数和凭据由 `/etc/security-index` 以及对应服务账号的配置目录管理。飞书本人绑定、运行数据和回执也留在实例内。

## 从主线构建

> 在 125 上从本机 `product/index4sec` 的指定提交构建一个发布目录。用现有服务账号和实例配置，验证所有者私聊原消息回复、临时「收到」添加与撤除，以及其他入口的投递限制。记录提交、实际进程和回退目录。

先在隔离测试环境运行以下回归。Node 使用该实例登记的运行时版本，依赖按所选提交的 lockfile 安装。

```sh
node scripts/run-with-clean-instance-env.mjs node tests/test-feishu-owner-private-receipt.mjs
node scripts/run-with-clean-instance-env.mjs node tests/test-feishu-connector-instance.mjs
```

用 `git archive <提交>` 导出到 `/opt/security-index/releases/<提交>`，安装该版本依赖，并记录提交。代码就绪后，`current` 链接可以让两个服务统一加载同一发布目录。这里的 [核心服务模板](../deploy/index4sec/security-index.service) 和 [飞书服务模板](../deploy/index4sec/security-index-feishu.service) 均指向 `current`。

本分支建立时，线上核心和飞书连接器仍使用各自已经验证的发布目录。首次切换前留存当前链接和两份 systemd 单元配置，核对连接器的 `40-owner-private-receipt.conf` 版本覆盖，并按 [服务管理说明](platform-skills/service-access.md) 一起切换。若版本包含状态结构变更，先查 [请求状态升级说明](request-state-upgrade.md)。验收以两个服务的实际进程路径、飞书连接就绪和本人私聊回执为准。回退时恢复上一组链接和单元配置，再重启对应服务。
