import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    testTimeout: 30_000, hookTimeout: 60_000, fileParallelism: false,
    // Garde réseau au niveau des sockets : aucun test ne peut joindre autre chose que la boucle locale.
    setupFiles: ["./test/network-guard.mjs"],
  },
});
