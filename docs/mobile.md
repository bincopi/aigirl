# 在手机上打开

服务端和前端是同一台机器上的两部分。手机上要能用，关键在于**页面和 `/api` 必须同源**：
前端的请求都是相对路径（`/api/v1/...`、`/live2d/...`），换一个域名就会出现 CORS 和资源 404。

下面三种方式按"能用范围"从窄到宽排列，可以同时准备。

## 一、局域网（最快，只在家）

```bash
npm run build          # 生成 apps/web/dist
HOST=0.0.0.0 npm run dev:server
```

服务端会自动托管 `apps/web/dist`，于是 `http://<笔记本 IP>:8787/` 就是一个完整可用的页面。
手机连同一个 wifi，浏览器打开这个地址即可。

- 优点：零配置，`http://` 下 iOS 也不会拦截麦克风/音频（本项目目前只用播放）。
- 缺点：出门就废；`http://` 不是安全上下文，以后要接麦克风必须换 HTTPS。

查本机 IP：

```bash
ip -4 addr show scope global | grep -oP 'inet \K[\d.]+'
```

此时 **不要把 `HOST` 设成 `0.0.0.0` 又暴露到公网**：接口没有鉴权，任何能访问的人都能清空记忆、
消耗模型额度。局域网内用没问题，公网走第二种方式。

## 二、Cloudflare Tunnel（推荐，任何网络）

Cloudflare 免费，Tunnel 不需要开放路由器端口，也不用固定公网 IP。你有自己的域名时这是最省事的。

1. 域名接入 Cloudflare（NS 改成 Cloudflare 分配的两个）。
2. 安装 `cloudflared`：

   ```bash
   # Debian，走 Cloudflare 官方源，安装包约 20 MB
   sudo mkdir -p --mode=0755 /usr/share/keyrings
   curl -fsSL https://pkg.cloudflare.com/cloudflare-public-v2.gpg \
     | sudo tee /usr/share/keyrings/cloudflare-public-v2.gpg >/dev/null
   echo 'deb [signed-by=/usr/share/keyrings/cloudflare-public-v2.gpg] \
   https://pkg.cloudflare.com/cloudflared any main' \
     | sudo tee /etc/apt/sources.list.d/cloudflared.list
   sudo apt-get update -o Acquire::ForceIPv4=true
   sudo apt-get install -y cloudflared -o Acquire::ForceIPv4=true
   ```

3. 登录并建隧道（这一步会打开浏览器，需要你在本机点授权）：

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create aigirl
   cloudflared tunnel route dns aigirl chat.你的域名
   ```

4. `~/.cloudflared/config.yml`：

   ```yaml
   tunnel: aigirl
   credentials-file: /home/cyb/.cloudflared/<隧道 ID>.json
   ingress:
     - hostname: chat.你的域名
       service: http://127.0.0.1:8787
     - service: http_status:404
   ```

5. 前台跑起来验证：

   ```bash
   cloudflared tunnel run aigirl
   ```

   手机上打开 `https://chat.你的域名/` 应该和本机一样。

### 一定要加 Cloudflare Access

接口没有登录，隧道一开就是公网可达。Access 可以免费挡在隧道前面：

1. Cloudflare 控制台 → Zero Trust → Access → Applications → Add an application → Self-hosted。
2. 域名填 `chat.你的域名`。
3. Policy：Action `Allow`，Include `Emails`，填你自己的邮箱。
4. 保存后手机第一次打开会要求邮箱验证码，之后有 Cookie 就不用了。

Access 只放行通过认证的人，`/api/v1/*` 也在保护范围内。**不做这一步不要长期开着隧道。**

### 让它开机自启

```bash
sudo cloudflared service install
sudo systemctl enable --now cloudflared
```

服务端本身没有随开机启动，需要的话用 systemd 或 tmux 管住 `npm run dev:server`。

## 三、开发时用 Vite 的热更新

`npm run dev` 会同时起 Vite（5173）和 Hono（8787），Vite 把 `/api` 代理到 8787。
`vite.config.ts` 已经设了 `host: true` 和 `allowedHosts: true`，所以：

```bash
npm run dev
# 手机访问 http://<笔记本 IP>:5173/
```

热更新能用，但 Vite 的 `/live2d` 走的是 `apps/web/public`，和构建后由 Hono 托管的那份是同一个目录，
所以两边的模型资源一致。

## iOS 上必须注意的两件事

1. **音频要先用一次用户手势解锁。** 页面在点"发送"或"试听"时会播一段 10 ms 静音来解锁
   `<audio>`；不做的话，回复到达时的自动朗读会被 Safari 静默拦下。
2. **`<audio>` 不要用 MediaSource。** Safari 不支持把 mp3 流塞进 MSE，所以服务端按句返回完整
   mp3，前端用 `new Audio(blobUrl)` 排队播放。这条路径已经实现，不需要额外处理。

## 常见问题

- **页面能开但 `/api` 404**：说明只起了 Vite、没起 Hono，或者隧道指向了 5173。隧道要指 `8787`。
- **模型加载不出来**：`/live2d/*` 必须由同一个 host 提供。用 Tunnel 时确认 `apps/web/dist` 里有
  `live2d` 目录（`npm run build` 会把 `public` 拷过去）。
- **没有声音、但控制台没有报错**：先看 设置 → 语音 里"服务端语音"是否可用；
  不可用时会自动退回系统语音，而某些桌面浏览器没有中文音色。
