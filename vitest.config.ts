import { defineConfig } from "vitest/config";

// 单元测试只跑 src/**, 浏览器端到端测试在 e2e/ (由 Playwright 运行)
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
