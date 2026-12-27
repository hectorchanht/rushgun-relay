# rushgun-relay

**[繁體中文](README.md) | [English](README.en.md)**

[rushgun](https://rushgun.vercel.app) 的 Gun.js relay server：用戶之間的帖文即時同步，全靠它。

## 部署（Railway）

1. New project → Deploy from GitHub repo → `hectorchanht/rushgun-relay`
2. Settings → Networking → Generate Domain
3. 將 app 指向此 relay：Vercel project `rushgun-a1x8` → Environment Variables →
   `NEXT_PUBLIC_GUN_PEERS=https://<your-domain>/gun` → redeploy

無須設定任何 env var。Relay 不保存重要狀態（瀏覽器各自保留副本），只在 peer 之間轉發 graph 更新。
