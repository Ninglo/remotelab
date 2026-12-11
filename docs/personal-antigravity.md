# Personal Google accounts in Antigravity

## Standard Antigravity: sign in on the server

On Linux RemoteLab servers with the standard Antigravity CLI installed, open **Settings → Accounts → Google / Antigravity → Antigravity · 服务器登录** (direct link: `/?tab=settings#settings-server-antigravity`). No instance flag, separate guest, or extra user configuration is needed.

Click **绑定 Google 账号**, open the Google link, and paste the Google authorization code back into the private settings form. The link expires after five minutes if unused. This is the CLI's [official SSH authorization flow](https://antigravity.google/docs/install?tab=cli#remote-ssh-oauth-flow), not a Google device-code grant. No local CLI, Node.js, SSH access, or open terminal is required. Never send the authorization code in chat. Before marking the profile bound, the server verifies it using `agy usage`.

Choose the existing **Antigravity** harness. In Feishu, send `/harness antigravity` in the existing topic, then send the task normally. The verified sender's binding is used only for interactive requests; failures do not silently switch that request to the shared login. As with Codex, browser binding selects an account profile, not a new execution environment: the existing server runner, workspace and tools remain in use. Rebinding and disconnecting prevent new turns from reusing the old authorization. Runs that have already started may finish.

## SG shared login for Feishu

> Add a team Google account to this Index instance for standard Antigravity in Feishu. Keep personal logins and `/agy-us` unchanged. Verify the new account before enabling it.

In Index **Settings → Accounts → Google / Antigravity → Public → SG Antigravity · 飞书公用** (`/?tab=settings#settings-public-antigravity`), an existing administrator or a designated binder using their own browser session can start the Google authorization. Open the official Google link, select the approved team account, and return the code to the private form. The new login becomes active only after `agy usage` succeeds. Never send the code to a Feishu chat. Ordinary signed-in People can see status. Only administrators can disconnect the public login. To designate a binder without granting administrator access, the instance operator can set `REMOTELAB_PUBLIC_ANTIGRAVITY_BINDER_PERSON_IDS` in the Core service environment to a comma-separated list of verified RemoteLab Person IDs, then reload the service. The permission is limited to binding or replacing this one SG login from a personal browser session. Remove the ID and reload to revoke the permission; this does not disconnect an already bound team account.

An admitted human Feishu request to standard Antigravity (including `/agy-h`, `/agy-c`, or `/agy-n` on Index) uses the sender’s personal binding first, then this shared binding, then the legacy host login **if no managed binding is configured**. A selected binding that fails is not silently replaced. Existing Bot access still applies. Web requests, automated work, and `/agy-us` keep their existing account selection. Multiple shared logins and quota rotation are not provided by this flow.

Verify with an admitted Feishu sender who hasn't bound a personal account, in a new topic. The public login remains on SG in a separate credential profile; members share its quota, not the authorization code. A failed replacement keeps the running binding. Removing the public binding restores the existing host login for new eligible requests. Changing the active account does not resume its predecessor’s provider conversation. Grant invocation only on a trusted instance: this setting is not OS isolation for processes that share the service user.

## Legacy local-device pairing

The legacy option remains separate because it can read local files and access old local sessions; these are not moved to the server by Google login.

In Index, open **Settings → 我的 Antigravity → 连接个人 Gemini**. Download the connection program and run its login command on your own computer with Node.js 22 or later and Antigravity CLI installed. Sign in with your Google account in Antigravity, then exit the CLI. Generate an Index connection code, run the connection command shown in Settings, and enter the code in the same terminal. The code can be used once and expires after five minutes.

When the device terminal asks for a local folder, paste its local directory path, or press Enter to skip. Pick a folder you can share with Google. Enter `edit` at the next terminal prompt to let your own private Index web chats create and modify files in that folder with the paired device’s text editor. Enter keeps it read-only. For example, ask “在所选目录新建 测试.txt，写入第一版”, then “把第一版改为第二版并读回”. Files are written on the paired computer under the account running the connector. To change the grant, disconnect and pair again. In your own private Index chat, select **Antigravity · 个人 Google** and ask it to list the folder or quote a named text file. The device reads names and UTF-8 text on demand, including subdirectories. Large results are paged. A new pairing lets you change or clear the selection. For a read-only connection to an ordinary document folder, the CLI starts in the selected folder. Projects with startup customizations or inherited repository settings use an isolated working directory with access to the selected folder according to the pairing grant. Requests without private context access use the isolated directory.

In a private Index web chat with **Antigravity · 个人 Google**, send `列出本机目录` or `读取本机文件 子目录/说明.txt` to read from that folder directly. Pasted absolute paths inside the selected folder also work. Expand the tool record for the listing or source text. For analysis, type the file command on the first line and a question on the next line of the same message. The device sends the selected UTF-8 text page to Gemini directly. Use the displayed offset for additional pages. Blank selections, missing files and unsupported text encoding produce a diagnosis in the answer. Folder selection is independent of the optional historical transcript.

If Gemini reports that the tools are missing, run the latest downloaded worker and read its terminal after one request. It distinguishes a request without private context authorization, a CLI that did not request the tool list, and the tool names actually listed for that request. With a selected folder, ask for the contents of a known file by relative path. On Windows, use the worker's login command if the isolated profile requests sign-in.

During pairing, press Enter to confirm each request in the terminal, or type **y** to enable daily mode for that connection. In daily mode, text messages you send in your private Index web sessions run directly when you choose **Antigravity · 个人 Google**. The terminal must remain connected. Requests outside that scope still need individual confirmation. Each prompt runs through the signed-in Antigravity CLI. The local CLI can use the Index lookup tool during a private request. Shell and browser tools are blocked. For an edit-enabled private web request, Gemini can call `write_paired_file` to create a UTF-8 file in an existing directory or replace a unique passage in a text file of up to 32 MiB. The CLI starts in an isolated directory. All other requests use the read-only policy. The optional device reader skips linked files. Connections renew while the terminal is present. Disconnect in Settings or press Ctrl+C in the terminal to revoke access.

The current worker can share one historical Antigravity transcript at pairing. Enter its conversation ID (or a unique prefix of at least eight characters) or the absolute path to an exported UTF-8 TXT/JSONL log. For an ID, the worker looks for the documented transcript in the CLI, App and IDE data directories. If the version did not save a transcript there, select an existing export. Leave the selection empty to skip history sharing. The device pins the selected file and exposes it only to human-initiated private Index web requests. Ask Gemini about the selected run, or send exactly `读取已选会话` to inspect the first page without invoking Gemini. For more, send the next command shown in the answer. Reconnect to select a different transcript.

For new private web turns, the updated worker reads native stream-json events. After the CLI returns, expand the process block in the Index conversation to inspect reported tool names, arguments, output or errors, step duration and thinking token counts when provided. Long fields and excess events are marked as truncated. A cancelled or disconnected device may return no trace. Older workers return their usual final answer. Download the new worker in Settings and reconnect to enable details.

Google credentials remain in the local Antigravity profile. Index retains the messages and responses in its usual Session history. Index routes a new request to the accepting person's connection and never falls back to a shared Antigravity login. A paired device cannot receive another person's requests. Follow-ups use that Session's local conversation while the connection is open. After a reconnect or Index restart, pair the device again. A stopped, disconnected or interrupted request is not automatically sent again.

The model picker uses the list reported by `agy models` from the paired device's Index Google profile. Models such as Gemini 4 Neon appear when that profile can use them. The **Default** option uses the local CLI's default. If only **Default** is available, download the latest connection program, reconnect, and refresh the page. An older connection program can still run the local default model. When a local call fails, Index displays the reported failure in the conversation.

Automatic memory review skips personal Antigravity turns. The access granted to a paired device applies to interactive requests from the account owner.

## Reference Index context

With **Antigravity · 个人 Google** selected, type your question and send it normally. Gemini decides when it needs past information and can call a read-only tool to search the relevant Index source. By confirming a request or enabling daily mode for the connection, you permit eligible requests to send matching excerpts and source links to Google within your existing Index access. Index returns up to four excerpts per call and expires lookup access when the request ends. The tool is available in eligible private Sessions. If you already connected a device using an older program, download the updated program and reconnect to enable this tool. Your existing local Google login can be reused.

- Dialogue search covers visible messages in the Index Sessions you own, including previous Codex and Gemini answers. Hidden blocks, background operations, assistant progress and tool output are excluded.
- Dialogue search also lists your own SG Codex session titles from the shared session catalog (title, time, account and `codex resume <id>`; no transcript). Only your own entries are returned; open the original in SG Codex.
- Project memory uses the registered project ledger. It covers projects explicitly bound to your Sessions or confirmed in your verified participation records. A result links to the registered project brief or the associated Session.
- Work summaries show the goal, conclusions and next steps recorded for your Sessions and the latest outcome of your own registered work.

This feature covers sources that Index can read. Provider conversations that exist outside Index and the company directory are outside this search.

## Troubleshoot Google sign-in on the server

For the server browser binding, Index runs `agy usage` before replacing the saved binding. If the check fails, share the diagnostic reference shown in Settings with the operator. The operator can match it to `[antigravity-usage]` in the chat service log, which records the failure category and recognized HTTP, provider, network, or process codes. The log does not include raw CLI output, email addresses, OAuth codes, or tokens. A generic eligibility-check error or an HTTP 403 alone does not show that the account is ineligible.

## Instance enablement

> Enable personal Antigravity on the requested instance. Set `REMOTELAB_PERSONAL_ANTIGRAVITY=1` on its chat service. Verify the real browser/API flow with two test People and two devices, then have real account owners sign in on their own computers and verify which Google accounts the runs used. Do not share or copy credentials between devices or into Index.

The feature is off by default. Removed or expired device connections end pending requests and require a fresh pairing. Remove the instance flag and restart its chat service to disable the entry point.

Automated verification uses two Index accounts and checks the MCP tool over stdio against the real lookup route. Google account behavior requires a signed-in device check.

```sh
node scripts/run-with-clean-instance-env.mjs node tests/test-personal-antigravity.mjs
```
