# Employee website login

Give the agent: “Use the current instance's shared employee login for this new
website. The human who creates it is responsible, every company employee can
access it, and administrator positions remain reserved. Reuse existing login
state and implement only login.” Provide the source directory or a healthy
loopback service and its stable slug. The accepted human Request supplies the
creator; a manual or unattended publication supplies `--owner <person-id>`.

[项目总站](/sites) 自动汇总当前实例的静态发布和动态入口，并支持外部网站登记、维护信息补充与迁移清单导出；沿用同一员工登录。详见 [总站登记与迁移清单](site-directory.md)。

## 当前使用飞书员工登录

[点击体验首次登录与站点切换](/public-pages/remotelab-architecture-atlas/employee-login-demo.html)。
演示位于现有整体说明网站，只切换模拟画面，不接触真实登录态。
首次身份确认继续使用飞书设备授权；配置下述跨域入口后，独立域名也复用同一次确认。
另一个 Muka 公司网关适配器仍未启用，不影响这里的员工网站单点登录。

实际访问顺序是：打开目标网站 → 未登录则跳到 `/site-login?returnTo=原网址`
（独立域名自动转到统一入口）→
点击“使用飞书登录”，在新标签页完成飞书身份确认 → 回到原标签页，它检测到成功后自动进入原网站。
飞书页不负责跳到各个业务网站；原登录页按飞书给定间隔查询授权结果，再按 `returnTo` 继续。
已有有效身份时直接进入，正常切站无需再打开飞书。

RemoteLab 控制台在 `/login` 提供“使用飞书登录 / 注册”。员工点击 Session 链接后，
原地址通过 `next` 保留；飞书确认完成后回到原标签页，自动登记员工身份并进入原地址。
启用员工注册的实例无需员工填写账号名、身份码或密码。公司身份由飞书返回的公司标识和
用户标识核验，服务端沿既有 Person 登记稳定身份；不按姓名匹配或接管其他账号。
已有账号仍使用同一 Person，历史会话归属保持。原账号和 Token 入口折叠在“其他登录方式”。

员工注册需在实例 `site-login.json` 设置 `workbenchRegistration: true`；默认关闭，
仅适用于当前飞书设备授权提供方。员工网站访问本身不自动开通控制台：首次明确点击
飞书登录并完成核验时才登记。登记的是普通个人账号，管理员授权程序不变。
没有原 Session 访问权时，返回 403 并显示可读说明和“进入我的工作区”，不泄露会话内容。
主动退出后仍停留在登录页，重新点击飞书按钮才复用已有员工身份。

若实例另行启用了[飞书通讯录部门准入](feishu-bot-setup.md#department-admission)，
机器人和控制台接受指定部门的直属成员，以及实例单独登记、每次同步经通讯录核实的员工。控制台按本人绑定的同一应用飞书身份校验，
包括已有账号、已有登录、密码和令牌入口；无法唯一匹配或名单过期时不开放工作台。
调出部门不会删除账号或历史会话，调入后可按原规则登录或注册。
这不改变管理员名单、会话归属、源码修改权限或员工网站的访问范围。
若飞书连接器另行通过 `accessPolicy.allowedGroupChatIds` 为指定群聊放行全员消息与群内卡片，
该例外仅作用于对应飞书群聊，不扩大控制台登录、私聊、其他群或文档评论准入。
不在使用范围的员工仍可通过原链接访问已向自己共享的产物。

`POST /api/auth/feishu/complete` 接受同源 JSON `{next}`，仅使用服务端已核验身份，
忽略客户端传入的姓名、身份码、Person 或角色。注册为既有 Person 增加绑定其飞书
identity 的 `feishu` 登录方式及 Web identity，不发行额外密码或 bearer token。
并发或重复完成请求保持同一身份与一份登记；登记和浏览器会话持久化后才签发控制台 Cookie。
已有控制台会话优先，不切换人员。旧 `/login/feishu` 回调继续兼容；员工网站的
`/site-login` 流程保持原入口。已登记员工后续复用飞书身份登录。

浏览器回归入口为 `tests/test-workbench-login-browser.mjs`，通过
`EMPLOYEE_TEST_PLAYWRIGHT` 和 `EMPLOYEE_TEST_CHROME` 指定已有 Playwright 模块与 Chromium。
测试使用隔离身份与飞书响应夹具，覆盖首次自动注册直达目标、既有账号、已核身份复用、
退出暂停、弹窗拦截、内联拒绝，以及桌面／手机和浅色／深色布局。
`tests/test-workbench-registration.mjs` 覆盖配置关闭、身份校验、拒绝客户端身份指定、
持久化失败重试、并发登记和注册后的会话隔离；夹具不代替真人飞书确认体验。

| 现有组件 | 承担的工作 |
| --- | --- |
| 域名的 HTTPS／反向代理入口 | 将静态网站、动态网站与登录请求送到同一 RemoteLab 服务 |
| 静态发布 `/public-pages/<slug>/` | 发布时登记员工访问和负责人；服务端检查登录后才返回 HTML、数据与图片 |
| 动态预览 `/preview/<slug>/` | 检查登录后代理到本机服务，并向服务传递已核人员身份 |
| 统一员工登录 `/site-login` | 调用飞书设备授权接口，核对公司标识，签发员工会话，已登记的独立域名通过一次性凭证复用 |
| 浏览器与服务端会话存储 | 浏览器保存 HttpOnly Cookie；服务端持久化会话，避免每次访问都调用飞书 |

新建网站复用静态发布器或动态预览入口即可接入。负责人取创建人的已核身份，公司员工均可访问；
管理员字段预留，不增加角色管理。独立域名仍各有自己的 Cookie，但配置跨域登录后可自动取得同一员工会话；
其他浏览器、浏览器配置文件或独立 WebView 需要分别登录。
当前实现不要求先到网站门户挑选站点，也没有替旧站自动移除原有密码。

## Configuration and scope

For the existing device provider, `site-login.json` in the instance config directory contains `realm`, `tenantKey`,
`feishuConfigPath`, and optional `personIds` for already verified employees who
also have a RemoteLab login. The application credentials remain in the existing
private file, not source code. Existing research deployments can reuse
`qianyan-internal.json` without copying credentials. No new Feishu scopes or
redirect domain are required for the existing device authorization flow.

Configured instances default new `publish static` and `preview expose` sites to
`employee`. Static publishing can explicitly select `--access public`; previews
can select `--access basic`. Replacements preserve existing access and owner.
Unconfigured instances retain legacy defaults. Invalid configuration is an
error, not a reason to publish an employee site publicly.

The publication records `ownerPersonId` from the accepted input's verified Person
and `adminPersonIds: []`. These fields record responsibility and reserve future
administrators; they do not add permissions, role workflows or control-plane access.
There is no project restriction: an identity returned by the configured Feishu
application with the configured company `tenant_key` is accepted.

## INDX service reader

Give the deployment agent the INDX instance and the URL of a managed employee
static publication. Enable `REMOTELAB_INDX_SITE_READER_ENABLED=1`
only for the INDX Linux chat-server at `https://index.jiujianian.dev`. The reader
is off by default. It binds IPv4 `127.0.0.1` exclusively on
`REMOTELAB_INDX_SITE_READER_PORT` (default `7599`, below the guest port range).
Keep this port out of Cloudflare Tunnel and reverse-proxy origins.

The independent identity `indx-static-site-reader` reads files via GET and HEAD
from this instance's managed `public-pages` storage. The publication record
`_remote_publish.json` must specify `access: "employee"`, using the same rule as
the core employee static gateway. The publisher records the requesting human's
`ownerPersonId` for attribution. The service identity has its own credential and
produces no cookies or employee headers. Public publications return 403 on the
reader and retain their regular URLs. Unmanaged and missing paths return 404.
Dynamic previews, console routes and publication metadata are outside scope.

For a legacy record with no `access`, first verify that its formal URL is
covered by the employee ingress. The instance operator can then backfill
`access: "employee"` in that record. This lets both the core gateway and the
reader honor the verified policy. An absent field alone grants no reader
access.

The existing `api-logs/YYYY-MM-DD.jsonl` records every parsed HTTP request
as `static_site_reader` with timestamp, service identity, slug, method, path
without query, status, response bytes and denial reason.

The credential file is `site-reader/index.key` under the absolute instance config
directory. On INDX it is `/home/index/.config/remotelab/site-reader/index.key`.
Create or rotate it as the service user. The listener reads the mode-0600
file on every request. Removing it revokes access immediately. Atomic replacement
invalidates the old key on the next request and enables the new one. Both work
with the listener running.

```bash
reader_dir="$HOME/.config/remotelab/site-reader"
install -d -m 0700 "$reader_dir"
reader_key_tmp=$(mktemp "$reader_dir/.index.key.XXXXXX")
openssl rand -hex 32 > "$reader_key_tmp" && mv -f "$reader_key_tmp" "$reader_dir/index.key"

# Revoke the credential immediately.
# rm -f -- "$reader_dir/index.key"
```

To disable individual sites, atomically replace `site-reader/exclusions.json`
with the complete JSON array of disabled slugs, for example
`["example-disabled-site"]`. Preserve other entries when changing the array.
A missing file means no exclusions. An invalid file makes eligible reads
fail with 503 until it is corrected. Changes apply on the next request.

After the authorized restart, run these checks as the INDX service user.

```bash
install -d "$HOME/.local/bin"
ln -s /data/remotelab-main/scripts/remotelab-read-own-static-site.mjs "$HOME/.local/bin/remotelab-read-own-static-site"
ss -ltn '( sport = :7599 )'
curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:7599/public-pages/example/index.html
# Expect only 127.0.0.1:7599 and HTTP 401 without a key.
remotelab-read-own-static-site "$INDX_EMPLOYEE_PUBLICATION_URL"
remotelab-read-own-static-site --render "$INDX_EMPLOYEE_PUBLICATION_URL"
```

Set `INDX_EMPLOYEE_PUBLICATION_URL` to the actual formal HTTPS URL including the
file path. The plain command prints the UTF-8 response text. Render mode prints
JSON with `title` and visible `page_text`. The instance installation supplies
defaults for every Agent session. Under the instance config directory, install
a pinned `playwright-core` package with npm `--prefix site-reader/browser`, and
link `site-reader/browser/chromium` to the installed executable for the
Chromium revision in that package's `browsers.json`. INDX uses Playwright
1.65.0 with Chromium revision 1254 (158.0.8127.18). The launcher resolves
its module at
`site-reader/browser/node_modules/playwright-core/index.mjs`. Both entries
should be accessible to the Agent service user. `INDX_SITE_READER_PLAYWRIGHT`
and `INDX_SITE_READER_CHROME` can override the corresponding absolute paths.
Render mode uses a fresh offline browser context.
The reader process supplies the bearer only to the loopback listener and relays
same-publication GET/HEAD responses into that context. Both modes cap output at
256 KiB. For network acceptance, also check the same port on a non-loopback host
address and confirm that no active tunnel or proxy origin points to the reader.

Test without Feishu using the existing browser fixture variables and
`node --test tests/test-indx-site-reader.mjs`. To roll back the feature, remove
the credential for immediate revocation, clear the enable flag from the service
environment, and restart the INDX chat-server through its existing manager.

## One login across managed sites

An anonymous navigation opens `/site-login`, then returns to the requested site.
The page checks existing login first. The first visitor opens the Feishu identity
confirmation; the page observes completion at the provider's interval and stops
at its deadline. Refreshing an existing attempt reuses its pending authorization.
The retry button remains available while waiting. Explicit retry requests a new
Feishu link and replaces only that browser's pending attempt; it does not sign out
existing sessions. If Feishu shows an invalid-request page, return to the original
login tab and select “重新获取登录链接”. Clicking a link after its deadline also
refreshes it before opening Feishu, even when background timers were suspended.
No website password is issued.

A valid RemoteLab browser session with an exact Feishu identity in the configured
realm is already verified, receives a shared employee cookie, and enters websites without another Feishu
confirmation. Explicit `personIds` remain supported. A service credential does
not establish a human browser identity. A stale shared cookie does not hide a
valid legacy research cookie; the latter upgrades without reauthorization.

`employee_site_session` is host-only, HttpOnly, SameSite=Lax, Secure on HTTPS and
scoped to `/`. Static pages, previews and research internal APIs share it on the
same instance domain. The existing `qianyan-identity.json` durable store is reused.
Old path-scoped research cookies upgrade through the existing research identity
endpoint without another Feishu prompt. Valid sessions renew to 30 days at most
once per day; normal requests and renewal do not call Feishu. Each site's login
status check synchronizes its browser cookie to the current shared expiry,
including renewals on another host, without writing the session again. A host's
cookie can only be updated while that host is visited. Restarting the service
preserves sessions. Logout removes the server-side session.

Without `sso.issuerOrigin`, reuse is limited to one hostname. With it, the registered
independent hosts use the cross-domain flow below. A different browser/profile
still needs its own login. No broad parent-domain cookie is issued. Independently
hosted sites must terminate at the same managed ingress; unrelated services and
other RemoteLab instances are not automatically trusted.
Existing Basic Auth sites use the explicit migration below. Employee status synchronization and
offboarding remain outside this login-only scope.

## Cross-domain login and future websites

Give the agent: “Enable one Feishu login across this instance's internal websites.
Use its stable HTTPS domain as the issuer, keep the current tenant, identities,
application permissions and public/machine exceptions, and make new managed sites
inherit the same login. Verify the original deep links across different hosts.”
The issuer and participants must reach the same instance and its identity store.
This feature does not activate the separately paused Muka company gateway.

Add to the existing private `site-login.json`, preserving its other fields:

```json
{"sso":{"issuerOrigin":"https://index.example.test"}}
```

The issuer is an exact HTTPS origin (loopback HTTP is accepted for local development).
Participant origins are **only** the HTTPS hosts already registered in
`employee-site-hosts.json`; there is no second client list. A new static publication
or employee preview inherits login automatically on the main domain. A new independent
hostname joins when its complete ingress and host route are registered there; direct
proxies to the application bypass this mechanism and must not be used for internal sites.
The existing `publish static` / `preview expose` employee defaults, ownership metadata,
explicit public publications and exact authenticated machine routes remain unchanged.

The flow is: website → issuer → website. The issuer reuses a valid employee or
exactly bound Feishu workbench identity; otherwise its existing device flow asks
for Feishu confirmation once. It returns a random code that expires in 60 seconds.
The code is bound to the registered destination, a 10-minute initiating request,
and a random HttpOnly/Secure/SameSite=Lax `__Host-employee_sso_*` browser cookie.
Atomic consumption prevents replay, including concurrent callbacks. Original query
strings and fragments are returned intact. Credentials never appear in URLs or HTML.
The application still receives only the already verified Person header, with its
original operation and role restrictions.

Each host receives its own host-only cookie referencing the **same** durable employee
session. Logout revokes that session across participating sites; remaining cookies
cannot revive it. An existing separate workbench login may establish a new employee
session on the next explicit login, as before. Sessions created before enabling SSO
remain usable; a browser that only has an old independent-site cookie may need one
initial confirmation at the issuer. Different browsers and WebViews remain separate.

Temporary requests and grants use indexed SQLite through the existing worker at
`employee-site-sso.json.sqlite` (mode 0600). Every use checks expiry; each new start
removes expired records. Completed requests and redeemed codes are deleted atomically.
The short-lived grant contains the session token only in server-side state. Service
restart preserves both the browser binding and one-use semantics; storage errors fail
closed. Disabling only `sso` restores per-host login without deleting existing sessions.

`tests/test-site-login-sso.mjs` covers genuine HTTPS/browser redirects across four fixture
origins, one Feishu confirmation, a newly registered host, deep links, identity labels,
shared logout, expiry, replay races, wrong browsers/audiences and preserved API/media
restrictions. The provider is isolated test data, not a live human Feishu authorization.

## Authentication boundary

The server checks employee static publication metadata before resolving **any**
asset. Responses use `private, no-store`. Only the managed `/public-pages` ingress
can publish employee pages; an alternate static server over the same directory
would bypass this protection and must not be configured. Public pages retain
their original public contract. Published MP4/WebM/MOV/M4V use video MIME types and
the existing byte-range response for seeking. Employee authorization runs before
full or partial media responses; private cache and Cookie variation apply to both.

Employee previews authenticate before proxying. Their upstream has no second
login, listens only on loopback, and receives `x-remotelab-person-id` generated by
the proxy. Browser cookies, bearer tokens and forged identity headers are not
forwarded. The existing allowed-method and exact POST-path registration remain;
employee POSTs additionally require the same origin. Application input validation
and business behavior stay with the application.

The employee cookie does not directly authenticate control-plane APIs. The
RemoteLab login page completes Feishu authorization in its original card via
`POST /api/auth/feishu/complete`; `/login/feishu?next=...` remains a compatible
callback. An existing valid workbench session continues unchanged; otherwise, a verified employee maps to the exact
existing Person with a personal password, token or enrolled Feishu sign-in method and Web identity.
With explicit instance opt-in, verified new employees are registered automatically
on their explicit Feishu login. Without opt-in, unprovisioned employees are not admitted.
The bridge persists an ordinary workbench session before redirecting.
The original password and Token forms remain usable when the optional bridge is
unavailable; they remain under “Other sign-in methods”. Existing requests, Sessions and credentials are not rewritten.
An explicit workbench logout pauses automatic re-entry in that browser. The
login form remains visible until the person chooses Feishu or successfully uses
the original credential again. Employee website sessions are retained, so signing
out of the console does not interrupt other websites.

## Existing websites: Feishu entry without a first password login

Ask the agent to migrate the existing website's entry to Feishu, preserve its
original people/roles and direct authenticated callers, and verify the first
employee visit without supplying any website password. Use
`preview migrate-login --slug <existing-name> --credential-file <private-json>`.
The private JSON contains an upstream `authorization` and either `employees: true`
for an authorized shared employee site or `personIds` for its original private
users. Verify scope from the existing application; an employee identity does not
grant access to another person's account-binding service or a control console.

The gateway checks employee identity, selects the site's scoped credential and
forwards it only to the registered loopback port. Anonymous HTML goes to Feishu;
an already verified browser enters directly on its first visit. A private site's
other employees receive 403 without a password dialog. Original callers that
send their own Authorization continue through the original verifier. Registered
write paths, application roles, video ranges, owners and data remain unchanged.
If the upstream credential expires, return a mapping error without presenting
another password login. The migration keeps the original route intact and pins
the overlay and credential to the same port.

For an upstream with only a password hash, `lib/preview-upstream-auth.mjs` is a
small optional server adapter. Keep its original verifier, and also accept a
separate random `Bearer` capability marked `upstreamToken: true` in the private
binding. The adapter checks the capability against its own local port; the ingress
owns employee/person admission. This key is independent of user credentials and
is never placed in HTML, telemetry or the site directory. Applications with
different roles must map to the original role or a read-only role, never choose
an administrator implicitly. Keep the application loopback-only.

`tests/test-site-login-migration.mjs` covers first-visit entry, private/shared
scope, original calls, forged identity, cross-origin writes, video seek, expired
mapping and the port-scoped upstream adapter. A new employee publication checks
the actual GET entry: a second Basic challenge, login redirect or password form
rejects publication. Configured instances reject new `--access basic` routes.

### Optional credential caching for sites not yet migrated

Credential caching is not a completed Feishu migration. For a site intentionally
retaining its first password login, enable compatible identity reuse for existing Basic
websites, preserve the original URLs and allowed operations, and verify both the
old login and the exact person's reused login. Use `preview reuse-identity --slug
<existing-slug>` only after the original root still returns a Basic challenge.
It records `reuseIdentity: true` in private `site-identity-policies.json`, pinned to the current upstream port; it leaves the original route file untouched, including the port, owner, access mode, registered
POST paths and forwarded-header list. It does not restart the application.

The old Basic request continues unchanged. When a browser also has a verified
employee identity and its original Basic login succeeds at the site's root, the
proxy saves that site's accepted credential for that Person. Later requests from
that verified Person can reuse it; a different employee gets no grant. The
upstream still validates the credential on every request, so changing or revoking
the original credential takes effect. Explicit browser credentials take precedence.
Replayed authenticated writes require the same origin; original authenticated
requests retain their existing CSRF contract. Failed optional mapping storage
does not interrupt the old access path. Sharing a password alone never identifies
one employee, and anonymous historical visits are not attributed retrospectively.

`site-legacy-logins.json` is a private credential store (0600), outside Git. It
contains reusable Basic authorization and must remain with private instance
backup/credential handling; never include it in site-directory exports, telemetry
or public artifacts. Disable reuse by removing that site from `site-identity-policies.json`; original
Basic authentication remains in effect. Replacing the upstream port does not
inherit the old policy or credential mapping.

For an intentionally public existing application, `preview recognize-identity
--slug <existing-slug>` adds optional verified attribution without requiring login
or changing its original access. Anonymous and in-flight calls continue. Closing
public access requires a separate access-policy change; do not infer it from a
legacy `basic` metadata label. No automatic company-SSO switch is performed.

## Verification and rollout

Run `node scripts/run-with-clean-instance-env.mjs node tests/test-employee-site-login.mjs`.
`tests/test-workbench-site-login.mjs` covers existing-session precedence, the
exact original account, durable exchange, admission and failure compatibility;
`tests/test-legacy-site-login.mjs` covers preserved Basic calls and writes,
per-person reuse, forgery, revocation and private persistence.
Optional `EMPLOYEE_TEST_PLAYWRIGHT` (module path) and `EMPLOYEE_TEST_CHROME`
(executable path) exercise the actual login page at desktop/mobile sizes against
an isolated provider fixture. The fixture is not a real employee authorization.
Existing research, static publication and preview regression suites also apply.

Feishu device polling returns HTTP 400 with both `error: authorization_pending`
and numeric `code: 20094` while the person is confirming. This is a normal waiting
state, not an unavailable service. Preserve the attempt and provider polling
interval, then continue through token exchange, company validation and cookie
issuance. Regression fixtures include this real response shape; live verification
must observe provider polling, not stop when the authorization link appears.

Before enabling console registration, deploy the new auth normalizer to every active
consumer of this instance's auth document (Core, Connector and any separate display
server). An old process can drop the newly supported Feishu credential when saving.
Verify that existing administrator memberships and credentials are unchanged. Enable
only this instance's `workbenchRegistration` setting; other instances remain opted out.
Turning it off stops new registrations while enrolled users retain their sign-in.
Rollback uses a new revert commit and preserves identity/Session state; do not run an
older auth writer over newly enrolled credentials. No new monitor or scheduled job is
needed: login responses, the existing auth directory and Session access tests provide
verification. Production acceptance still needs a real employee to finish Feishu confirmation.

Verify the deployed anonymous boundary and actual Feishu authorization start.
Employee content still needs an authenticated content read; the publisher's
anonymous rejection result alone does not certify it. Keep existing URLs, owner
records and credentials when migrating a selected old site. Revert a migrated
route using its retained prior policy; do not make it public as a login fallback.

## Optional company SSO adapter (not active)

Company SSO rollout is paused by the requester on 2026-10-30. The current deployment continues to use the original Feishu employee login. The retained website adapter supports the existing Muka Envoy authentication contract.
This is application-side support, not an automatically registered production SSO
client. Production activation requires the SSO operator to register an independent
website client, grant its entry permission to employees, and connect the gateway.
Do not switch an instance's provider until that ingress works. A change to
`site-login.json` alone cannot connect a website to company SSO.

The intended experience is: open the target website → company SSO → return to that
website. An existing Hub/Data root session is reused by the company issuer; when
it is valid, entering a new application does not require another Feishu login.
Each application retains its own host-only cookies. No site directory or password
creation is required. Within the hosted-sites application, A and B share the same
gateway login. Browser/WebView cookie isolation still applies.

Give the deploying agent one packet: the registered issuer and app ID, website
origin, entry permission, gateway/backend connection, private source-key file,
and the SSO operator's registration/deployment entry. Reuse the company's existing
Envoy OAuth implementation, including PKCE, root-session validation, token refresh
and logout. Do not reconstruct these mechanisms inside each website.

```json
{
  "provider": "muka-sso-gateway",
  "issuer": "https://auth.example.test",
  "appId": "remotelab-sites",
  "publicOrigin": "https://sites.example.test",
  "entryPermission": "app.remotelab-sites.access",
  "sourceKeyFile": "/private/instance/site-sso-source.key"
}
```

Keep `sourceKeyFile` private (0600) and outside Git. It contains the independent
gateway-to-application source key, not a Hydra client secret or the Permission
Center internal key. The gateway must remove caller-supplied `x-muka-*` identity
headers and then insert the verified `x-muka-user-id`, `x-muka-platform-role`,
`x-muka-permissions`, base64url JSON `x-muka-user-profile`, and `x-muka-source-key`.
It must preserve the exact registered HTTPS origin in Host/forwarded headers.
The adapter validates the source key, origin, entry permission and profile ID
before registering an issuer/subject identity. A matching name/email never links
an unrelated existing Person automatically. New identities have no workbench credential.

The gateway must authenticate every employee HTML/data/asset request, `/preview`
request and `/api/site-login/*` request, and handle `/oauth2/callback` and
`/oauth2/signout` itself. `/site-login?returnTo=...` returns an authenticated user
to a same-origin target. An unconnected gateway returns 503 there, not an endless
login redirect. Existing public and Basic Auth routes must keep their policies;
the gateway cannot simply put the entire mixed workbench domain behind employee
SSO. A dedicated website ingress or a gateway route integration is a deployment
prerequisite. Future websites need to inherit that ingress automatically, without
a separate OAuth client or a manual route change for every publication.

SSO mode does not accept old employee cookies or workbench login as a fallback,
does not cache employee authorization locally, and does not create a second
30-day session. Root expiry, offboarding and revocation remain the company's
responsibility at the gateway. `POST /api/site-login/logout` returns
`state: redirect` and `redirect_url`; the caller must navigate to it to complete
company logout. Returning that URL alone does not mean the user has logged out.
The separate research API retains its previous identity configuration during
this hosted-site migration.

Control-console SSO is a later integration. The identity adapter can be reused,
but employee website access and even `platform_admin` do not grant workbench
access. Website creator and reserved administrator records remain unchanged.

Run `node scripts/run-with-clean-instance-env.mjs node tests/test-employee-site-gateway.mjs`
for the gateway contract fixtures and the existing employee-login regression.
Production acceptance still requires a real company login, Hub → website and
A → B reuse, direct-origin/header-forgery rejection, logout/expiry, restart, and
public/control-console policy preservation. Local fixtures do not establish that
the production gateway or employee grant exists.

## Unified identity indicator and independent hosts

Employee HTML pages served by static publications, employee previews, the site
 directory and the existing authenticated monitoring view share one top-right
identity indicator. It reads `/api/site-login/me`, displays `飞书认证：姓名` only
for a verified Feishu identity, and revalidates when returning to the tab. Other
accepted account identities are labelled `账号认证`. Expired or unavailable
identity never retains the prior success label. Embedded frames do not add a
second indicator. Pages, APIs and media reuse the same host-only session;
server checks do not create additional login screens. Login redirects preserve
application fragments such as `#platform?run=…`.

An independently hosted service can use the same login without changing its
public hostname. Route that host's complete ingress (including fallback tunnels)
to this instance, then configure `employee-site-hosts.json`:

```json
{"version":1,"hosts":{"results.example.test":{
  "port":18788,"readPaths":["^/$","^/ui(?:/.*)?$","^/healthz$"],
  "postPaths":[],"publicHealthPaths":["/healthz"],"forwardCookies":[]
}}}
```

Host dispatch precedes the console router. Only explicitly matched read paths,
exact POST paths, shared login endpoints and identity assets are reachable;
console APIs are unavailable on these hosts. Keep the original application's
path and operation restrictions. Read-path expressions must be anchored. Public
health paths are an explicit exception, not a data/API bypass. Existing native
role cookies may be named in `forwardCookies`; employee and console cookies and
client identity headers never reach the upstream. Writes require same-origin
requests. Video Range responses and streaming remain intact, while successful
HTML receives the shared indicator. A different hostname still has a separate
browser cookie. With `sso.issuerOrigin` configured, the same session is obtained
through the browser-bound single-use exchange below, without another Feishu prompt.

Device publishers use existing credentials, not human cookies. An employee
preview may declare exact `machinePaths` entries with `method` (`GET` or `POST`),
`path` and an absolute `bearerTokenFile`. POST paths must also be registered in
`postPaths`. The token is checked at the ingress and is forwarded only for that
matching device request. A device token cannot read other pages or invoke human
operations. Use this only for existing authenticated machine interfaces; do not
add anonymous exceptions to keep an old client working. Token files remain
private and outside source control. An authenticated person can still read a
registered GET path with the shared employee session.

Validation: `tests/test-employee-host-proxy.mjs` exercises isolated host routing,
identity-header rejection, cookie boundaries, original writes, compressed HTML,
video ranges and device scope. With `EMPLOYEE_TEST_PLAYWRIGHT` and
`EMPLOYEE_TEST_CHROME`, it also checks one indicator on desktop/mobile, embedded
frames, identity changes and session expiry. The fixtures do not simulate a
real employee completing Feishu confirmation.
