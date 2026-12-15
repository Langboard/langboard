import { createServer } from "vite";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const server = await createServer({
    configFile: false,
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
    optimizeDeps: { noDiscovery: true },
});
try {
    for (const file of process.argv.slice(2)) await server.ssrLoadModule(file);
} finally {
    await server.close();
}
