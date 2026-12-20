# WIRECRASH relay server

Online play normally connects players directly (WebRTC). Some networks (phone data, many home routers) block that.
This small server fixes it: every player connects to it and it passes the game messages around the room.
It runs no game logic, so it's light: a few players use a few hundred KB/s.

## Run it on Windows

1. Install Node.js and cloudflared (once):
   ```
   winget install OpenJS.NodeJS.LTS
   winget install Cloudflare.cloudflared
   ```
2. Double-click `start-server.bat`. It starts the relay on port 8787 and a Cloudflare Tunnel that gives it a
   public `https://` address, with no ports to open on the router.
3. Put that address in `RELAY_URL` in `src/net.js` as `wss://...` (or test it first by opening the game with
   `?relay=wss://your-address`).

A quick tunnel's address changes every time it starts. For a fixed one (the domain's DNS must be on Cloudflare):

```
cloudflared tunnel login
cloudflared tunnel create wirecrash
cloudflared tunnel route dns wirecrash play.techbrology.com
```

then put `wirecrash` in `tunnel.txt` next to the script. From then on `start-server.bat` always comes up on
`wss://play.techbrology.com`.

If the relay can't be reached, the game falls back to direct connections, so leaving `RELAY_URL` set while
the PC is off is fine.
