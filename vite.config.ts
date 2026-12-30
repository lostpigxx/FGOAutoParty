import { defineConfig, type Plugin } from "vite";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { dataStatus, refreshData } from "./server/refresh.mjs";

/** 内容版本号: 数据变化时 URL 变化, 让浏览器可以长期缓存快照 JSON */
function dataVersion(): string {
  const hash = createHash("sha256");
  for (const f of ["ces.json", "servants.json", "svt-map.json"]) {
    const file = path.join(process.cwd(), "public/data", f);
    if (existsSync(file)) hash.update(readFileSync(file));
  }
  return hash.digest("hex").slice(0, 12);
}

/** 开发服务器中间件: /api/refresh + /api/status */
function refreshPlugin(): Plugin {
  return {
    name: "fgo-data-refresh",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const url = req.url ?? "";
          if (url.startsWith("/api/refresh") && req.method === "POST") {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify(await refreshData(process.cwd())));
            return;
          }
          if (url.startsWith("/api/status")) {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify(await dataStatus(process.cwd())));
            return;
          }
        } catch (e) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: String(e) }));
          return;
        }
        next();
      });
    },
  };
}

/** 公开静态构建: 直接移除本地版才有的「更新数据」入口，避免加载数据时闪现 */
function staticDeployHtml(): Plugin {
  let isStatic = false;
  return {
    name: "fgo-static-deploy-html",
    apply: "build",
    configResolved(config) {
      isStatic = config.mode === "static";
    },
    transformIndexHtml(html) {
      if (!isStatic) return html;
      return html
        .replace(/\s*<button id="refreshData">一键更新数据<\/button>/, "")
        .replace(/\s*<li id="refreshDataHelp">[\s\S]*?<\/li>/, "")
        .replace(
          '<span id="dataStatus" class="meta">数据状态加载中…</span>',
          '<span id="dataStatus" class="meta snapshot-note">公开部署 · 内置数据快照 · 配置仅存于当前浏览器本地\n不会上传配置 · 仅匿名统计每日访客数</span>',
        );
    },
  };
}

export default defineConfig({
  base: "./",
  define: {
    __FGO_DATA_VERSION__: JSON.stringify(dataVersion()),
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
  plugins: [refreshPlugin(), staticDeployHtml()],
});
