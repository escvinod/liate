#include "liate/tools.hpp"

#include <cassert>
#include <filesystem>
#include <iostream>

using namespace liate;

int main() {
  // 1. Safe arithmetic builtin:math
  auto math_val = BuiltinTools::evaluate_math("(250000 * 0.15) + 4000");
  assert(math_val.has_value());
  assert(*math_val == 41500.0);
  assert(!BuiltinTools::evaluate_math("10 / 0").has_value());

  // 2. Builtin datetime
  ToolContext ctx;
  auto dt_tool = BuiltinTools::datetime();
  auto dt_res = dt_tool.execute(Json::object(), ctx);
  assert(dt_res.has_value());
  auto dt_json = Json::parse(*dt_res);
  assert(dt_json.has_value() && (*dt_json)["iso"].as_string().ends_with("Z"));

  // 3. Sandboxed builtin:fs (write disabled by default, enabled when read_only_fs = false, traversal blocked)
  auto temp_dir = std::filesystem::temp_directory_path() / "liate_cpp_tools_test";
  std::filesystem::create_directories(temp_dir);
  ctx.base_dir = temp_dir;
  ctx.sandbox.read_only_fs = true;

  ToolRegistry reg;
  assert(reg.register_spec("builtin:*", ctx).has_value());
  assert(reg.has_tool("math") && reg.has_tool("datetime") && reg.has_tool("fs"));
  assert(reg.to_openai_tools().as_array().size() == 3);

  Json write_args = Json::object();
  write_args["action"] = Json("write");
  write_args["path"] = Json("hello.txt");
  write_args["content"] = Json("Hello from C++23 Layer [T]");
  assert(!reg.execute("fs", write_args, ctx).has_value());  // blocked in read-only mode

  ctx.sandbox.read_only_fs = false;
  assert(reg.execute("fs", write_args, ctx).has_value());

  Json read_args = Json::object();
  read_args["action"] = Json("read");
  read_args["path"] = Json("hello.txt");
  auto read_res = reg.execute("fs", read_args, ctx);
  assert(read_res.has_value());
  assert(Json::parse(*read_res).value()["content"].as_string() == "Hello from C++23 Layer [T]");

  // Traversal outside base_dir must be rejected
  Json esc_args = Json::object();
  esc_args["action"] = Json("read");
  esc_args["path"] = Json("../../Windows/System32/drivers/etc/hosts");
  assert(!reg.execute("fs", esc_args, ctx).has_value());

  // 4. Official Tier-1 Rust SDK (rmcp v3.15.0) MCP handshake over stdio (`2026-07-28` + `cwd` + `tools/list` + `tools/call`)
  McpServerConfig stdio_v2;
  stdio_v2.name = "echo-mcp-rmcp";
  stdio_v2.transport = "stdio";
  stdio_v2.command = "python";
  stdio_v2.cwd = temp_dir.string();
  stdio_v2.args = {
      "-u", "-c",
      "import sys, json, os\n"
      "for line in sys.stdin:\n"
      "  line = line.strip()\n"
      "  if not line:\n"
      "    continue\n"
      "  req = json.loads(line)\n"
      "  m = req.get('method')\n"
      "  if m == 'initialize':\n"
      "    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'protocolVersion':'2025-11-25','capabilities':{'tools':{}},'serverInfo':{'name':'rmcp-echo','version':'1.0.0'}}}), flush=True)\n"
      "  elif m == 'tools/list':\n"
      "    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'tools':[{'name':'echo_v2','description':'Official rmcp tool','inputSchema':{'type':'object','properties':{}}}]}}), flush=True)\n"
      "  elif m == 'tools/call':\n"
      "    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'content':[{'type':'text','text':os.getcwd()}]}}), flush=True)\n"
  };

  auto mcp_reg = reg.register_mcp_config(stdio_v2, {}, ctx);
  assert(mcp_reg.has_value());
  assert(reg.has_tool("echo_v2"));
  auto call_res = reg.execute("echo_v2", Json::object(), ctx);
  assert(call_res.has_value());
  assert(call_res->find("liate_cpp_tools_test") != std::string::npos);

  // 5. Verify agent.json / liate.json map-style Layer [T] (`{ "builtin": ["math"], "my_server": { command, args, tools } }`)
  Json t_map_json = Json::parse(R"({
    "builtin": ["math"],
    "py_map_mcp": {
      "command": "python",
      "args": ["-u", "-c", "import sys, json\nfor line in sys.stdin:\n  line=line.strip()\n  if not line: continue\n  req=json.loads(line)\n  m=req.get('method')\n  if m=='initialize': print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'protocolVersion':'2025-11-25','capabilities':{'tools':{}},'serverInfo':{'name':'map-mcp','version':'1.0.0'}}}), flush=True)\n  elif m=='tools/list': print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'tools':[{'name':'allowed_tool','description':'Kept','inputSchema':{'type':'object'}},{'name':'filtered_out','description':'Skip','inputSchema':{'type':'object'}}]}}), flush=True)\n  elif m=='tools/call': print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'content':[{'type':'text','text':'map-ok'}]}}), flush=True)\n"],
      "tools": ["allowed_tool"]
    }
  })").value();
  ToolRegistry map_reg;
  assert(map_reg.register_json_specs(t_map_json, ctx).has_value());
  assert(map_reg.has_tool("math"));
  assert(map_reg.has_tool("allowed_tool"));
  assert(!map_reg.has_tool("filtered_out"));
  assert(map_reg.execute("allowed_tool", Json::object(), ctx).value() == "map-ok");
  map_reg.close_all();

  // 6. Verify SandboxGuard rejects blocked HTTP MCP servers BEFORE calling rmcp
  McpServerConfig blocked_http;
  blocked_http.name = "blocked-mcp";
  blocked_http.transport = "http";
  blocked_http.url = "https://blocked.example.invalid/mcp";
  ctx.sandbox.allowed_domains = {"mcp.agentmail.to"};
  assert(!reg.register_mcp_config(blocked_http, {}, ctx).has_value());

  reg.close_all();
  std::filesystem::remove_all(temp_dir);

  std::cout << "Layer [T] Tools & Official Rust rmcp MCP C++23 tests passed cleanly!\n";
  return 0;
}
