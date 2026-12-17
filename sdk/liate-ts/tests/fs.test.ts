import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  Agent,
  AgentLogger,
  CheckpointStore,
  DurableRunStore,
  EnvironmentResolver,
  Session,
  ToolRegistry,
  appendJsonlLineSync,
  assertSandboxPathAllowed,
  builtinFsTool,
  isSensitiveFilePath,
  liate,
  readJsonSafeSync,
  resolveLiateFile,
  resolveLiateRoot,
  resolveLiateSubdir,
  resolveSafePath,
  sanitizeFileSlug,
  writeFileAtomic,
  writeJsonAtomicSync
} from "../src/liate";

describe("System .liate Filesystem (core/fs), Layer [E] Path Sandbox & Layer [T] builtin:fs", () => {
  it("centralizes .liate paths, honors LIATE_HOME override, and blocks traversal/sensitive files", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-sysfs-"));
    const prevHome = process.env.LIATE_HOME;
    try {
      expect(resolveLiateRoot(tmpDir)).toBe(resolve(tmpDir, ".liate"));
      expect(resolveLiateSubdir("logs", tmpDir)).toBe(resolve(tmpDir, ".liate", "logs"));
      expect(resolveLiateSubdir("checkpoints", tmpDir)).toBe(resolve(tmpDir, ".liate", "checkpoints"));
      expect(resolveLiateFile("durable.db", tmpDir)).toBe(resolve(tmpDir, ".liate", "durable.db"));

      const customHome = join(tmpDir, "custom-liate-home");
      process.env.LIATE_HOME = customHome;
      expect(resolveLiateRoot(tmpDir)).toBe(resolve(customHome));
      expect(resolveLiateSubdir("sessions", tmpDir)).toBe(resolve(customHome, "sessions"));

      expect(sanitizeFileSlug("my agent / v1!!")).toBe("my-agent-v1");
      expect(() => resolveSafePath("../outside.txt", tmpDir)).toThrow("outside root directory");
      expect(() => resolveSafePath("D:\\outside\\secret.txt", "C:\\workspace")).toThrow("outside root directory");

      const outsideDir = mkdtempSync(join(tmpdir(), "liate-outside-"));
      try {
        const linkPath = join(tmpDir, "escape-link");
        let symlinkCreated = false;
        try {
          symlinkSync(outsideDir, linkPath, "dir");
          symlinkCreated = true;
        } catch {
          // Windows without Developer Mode / admin cannot create directory symlinks
        }
        if (symlinkCreated) {
          expect(() => resolveSafePath("escape-link/leak.txt", tmpDir)).toThrow("Symlink escape blocked");
        }
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }

      expect(isSensitiveFilePath(join(tmpDir, ".env"))).toBe(true);
      expect(isSensitiveFilePath(join(tmpDir, ".env.local"))).toBe(true);
      expect(isSensitiveFilePath(join(tmpDir, ".liate", "mcp.json"))).toBe(true);
      expect(isSensitiveFilePath(join(tmpDir, "src", "index.ts"))).toBe(false);
    } finally {
      if (prevHome === undefined) delete process.env.LIATE_HOME;
      else process.env.LIATE_HOME = prevHome;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("performs atomic writes and keeps internal CheckpointStore, DurableRunStore, Session & AgentLogger working cleanly", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-atomic-"));
    try {
      const atomicTxt = join(tmpDir, "nested", "notes.txt");
      await writeFileAtomic(atomicTxt, "hello-atomic");
      expect(readFileSync(atomicTxt, "utf-8")).toBe("hello-atomic");

      const jsonPath = join(tmpDir, "state.json");
      writeJsonAtomicSync(jsonPath, { ok: true, count: 2 }, true);
      expect(readJsonSafeSync(jsonPath)).toEqual({ ok: true, count: 2 });
      expect(readJsonSafeSync(join(tmpDir, "missing.json"), { empty: true })).toEqual({ empty: true });

      const jsonlPath = join(tmpDir, "events.jsonl");
      appendJsonlLineSync(jsonlPath, { event: "boot", step: 1 });
      appendJsonlLineSync(jsonlPath, { event: "done", step: 2 });
      const lines = readFileSync(jsonlPath, "utf-8").trim().split(/\r?\n/);
      expect(lines).toHaveLength(2);

      const ckptStore = new CheckpointStore(join(tmpDir, "checkpoints"));
      const cid = ckptStore.createId();
      ckptStore.save({
        checkpointId: cid,
        agentName: "fs-agent",
        step: 1,
        maxSteps: 3,
        model: "sarvam/sarvam-105b",
        systemInstruction: "sys",
        messages: [],
        steps: [],
        pendingToolCalls: [],
        status: "paused",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      expect(ckptStore.get(cid)?.agentName).toBe("fs-agent");

      const logger = new AgentLogger({ target: join(tmpDir, "logs") });
      logger.info("fs-agent", "fs.ok", { ok: true });
      expect(logger.query({ agentName: "fs-agent" })).toHaveLength(1);

      const durable = new DurableRunStore(join(tmpDir, "nested-db", "durable.db"));
      durable.close();

      const session = new Session(join(tmpDir, "sess", "chat.json"));
      await session.append({ role: "user", content: "hi" });
      expect(session.getMessages()).toHaveLength(1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces Layer [E] Sandbox path guards and executes built-in Layer [T] fs tool safely", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "liate-toolfs-"));
    const prevCwd = process.cwd();
    const prevAllowWrite = process.env.LIATE_FS_ALLOW_WRITE;
    delete process.env.LIATE_FS_ALLOW_WRITE;

    try {
      process.chdir(tmpDir);
      writeFileSync(join(tmpDir, ".env"), "SECRET=top_secret", "utf-8");
      await writeFileAtomic(join(tmpDir, "src", "hello.ts"), "export const greeting = 'namaste';\nexport const version = 2;");

      const sandbox = EnvironmentResolver.createSandbox({}, {
        allowedPaths: ["src", "docs"],
        deniedPaths: ["src/private"],
        readOnlyFs: true
      });

      expect(() => assertSandboxPathAllowed(join(tmpDir, ".env"), "read", sandbox)).toThrow("Sensitive file access denied");
      expect(() => assertSandboxPathAllowed(join(tmpDir, "src", "private", "key.txt"), "read", sandbox)).toThrow("deniedPaths");
      expect(() => assertSandboxPathAllowed(join(tmpDir, "other", "file.ts"), "read", sandbox)).toThrow("outside allowedPaths");
      expect(() => assertSandboxPathAllowed(join(tmpDir, "src", "out.ts"), "write", sandbox)).toThrow("read-only mode");

      const resolvedTools = await ToolRegistry.resolveTools(["builtin:fs"]);
      expect(resolvedTools.map((t) => t.name)).toContain("fs");
      const dictResolved = await ToolRegistry.resolveTools({ builtin: ["fs", "math"] });
      expect(dictResolved.map((t) => t.name)).toEqual(["fs", "math"]);

      // List + Stat + Read + Search
      const listed = JSON.parse(String(await builtinFsTool.execute({ action: "list", path: "src" })));
      expect(listed.entries.map((e: any) => e.path)).toContain("src/hello.ts");

      const statRes = JSON.parse(String(await builtinFsTool.execute({ action: "stat", path: "src/hello.ts" })));
      expect(statRes.kind).toBe("file");
      expect(statRes.sizeBytes).toBeGreaterThan(10);

      const readRes = JSON.parse(String(await builtinFsTool.execute({ action: "read", path: "src/hello.ts", startLine: 2, endLine: 2 })));
      expect(readRes.content).toBe("export const version = 2;");

      const searchRes = JSON.parse(String(await builtinFsTool.execute({ action: "search", path: ".", query: "namaste" })));
      expect(searchRes.count).toBe(1);
      expect(searchRes.matches[0].path).toBe("src/hello.ts");

      // Sensitive & read-only protections inside tool execution
      await expect(builtinFsTool.execute({ action: "read", path: ".env" })).rejects.toThrow("Sensitive file access denied");
      await expect(builtinFsTool.execute({ action: "read", path: "../escape.txt" })).rejects.toThrow("outside workspace");
      await expect(builtinFsTool.execute({ action: "write", path: "src/new.ts", content: "x" })).rejects.toThrow("read-only mode");

      // Opt-in write via context.sandbox.readOnlyFs = false
      const writeRes = JSON.parse(
        String(
          await builtinFsTool.execute(
            { action: "write", path: "docs/note.md", content: "# Release\nOK" },
            { agentName: "doc", intent: "doc", state: {}, sandbox: { allowedPaths: ["docs"], readOnlyFs: false } }
          )
        )
      );
      expect(writeRes.ok).toBe(true);
      expect(readFileSync(join(tmpDir, "docs", "note.md"), "utf-8")).toBe("# Release\nOK");

      // Verify Agent.run passes Layer [E].sandbox cleanly into ReActLoop tools
      const origFetch = globalThis.fetch;
      let fetchStep = 0;
      (globalThis as any).fetch = async () => {
        fetchStep++;
        if (fetchStep === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_fs_read",
                        type: "function",
                        function: { name: "fs", arguments: JSON.stringify({ action: "read", path: "src/hello.ts" }) }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "Read src/hello.ts cleanly" }, finish_reason: "stop" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      try {
        class LocalFsAgent extends liate {
          llm = "sarvam/sarvam-105b";
          agent = { name: "local-fs-agent" };
          tools = { builtin: ["fs"] };
          environment = { sandbox: { allowedPaths: ["src"], readOnlyFs: true } };
        }
        const runRes = await new LocalFsAgent().run("Inspect src/hello.ts", { apiKey: "mock-key" });
        expect(runRes.finishReason).toBe("stop");
        expect(runRes.text).toBe("Read src/hello.ts cleanly");
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      process.chdir(prevCwd);
      if (prevAllowWrite === undefined) delete process.env.LIATE_FS_ALLOW_WRITE;
      else process.env.LIATE_FS_ALLOW_WRITE = prevAllowWrite;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
