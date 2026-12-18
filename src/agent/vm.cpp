#include "liate/orchestrator.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <map>
#include <memory>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace liate {

namespace {

enum class TokKind {
  Eof,
  Newline,
  Indent,
  Dedent,
  Number,
  String,
  Ident,
  TrueLit,
  FalseLit,
  NullLit,
  KwIf,
  KwElif,
  KwElse,
  KwWhile,
  KwFor,
  KwIn,
  KwNot,
  KwAnd,
  KwOr,
  KwDef,
  KwReturn,
  KwBreak,
  KwContinue,
  KwPass,
  KwLet,
  Plus,
  Minus,
  Star,
  StarStar,
  Slash,
  SlashSlash,
  Percent,
  Assign,
  PlusAssign,
  MinusAssign,
  StarAssign,
  SlashAssign,
  Eq,
  Ne,
  Lt,
  Le,
  Gt,
  Ge,
  AndAnd,
  OrOr,
  Bang,
  LParen,
  RParen,
  LBracket,
  RBracket,
  LBrace,
  RBrace,
  Comma,
  Colon,
  Dot,
};

struct Token {
  TokKind kind = TokKind::Eof;
  std::string text;
  double num_val = 0.0;
  int line = 1;
};

struct VmError : std::runtime_error {
  using std::runtime_error::runtime_error;
};

struct ReturnSignal {
  Json value;
};
struct BreakSignal {};
struct ContinueSignal {};
struct FinalResultSignal {
  Json value;
};

struct UserFunction {
  std::string name;
  std::vector<std::string> params;
  size_t body_start_idx = 0;  // Unused: AST Stmt pointer stored separately
  std::shared_ptr<struct BlockNode> body;
};

struct BlockNode;

struct ExprNode {
  enum class Kind { Literal, Var, List, Dict, Unary, Binary, Index, Member, Call };
  Kind kind = Kind::Literal;
  Json literal;
  std::string name;
  std::string op;
  std::vector<std::shared_ptr<ExprNode>> children;
  std::vector<std::pair<std::string, std::shared_ptr<ExprNode>>> dict_entries;
  struct Arg {
    std::string kw;
    std::shared_ptr<ExprNode> val;
  };
  std::vector<Arg> call_args;
  int line = 1;
};

struct StmtNode {
  enum class Kind { Expr, Assign, CompoundAssign, If, While, For, Def, Return, Break, Continue, Pass };
  Kind kind = Kind::Pass;
  std::shared_ptr<ExprNode> expr;
  std::shared_ptr<ExprNode> target;  // Var, Index, or Member for Assign
  std::string op;
  std::string var_name;
  std::vector<std::string> params;
  struct Branch {
    std::shared_ptr<ExprNode> cond;  // null for else
    std::shared_ptr<BlockNode> body;
  };
  std::vector<Branch> branches;
  std::shared_ptr<BlockNode> body;
  int line = 1;
};

struct BlockNode {
  std::vector<std::shared_ptr<StmtNode>> stmts;
};

std::vector<Token> tokenize(std::string_view src) {
  std::vector<Token> tokens;
  std::vector<int> indents = {0};
  int paren_depth = 0;
  int line = 1;
  size_t i = 0;
  bool at_line_start = true;

  auto push_tok = [&](TokKind k, std::string t = "", double num = 0.0) {
    tokens.push_back(Token{.kind = k, .text = std::move(t), .num_val = num, .line = line});
  };

  while (i < src.size()) {
    if (at_line_start && paren_depth == 0) {
      int spaces = 0;
      size_t scan = i;
      while (scan < src.size() && (src[scan] == ' ' || src[scan] == '\t')) {
        spaces += (src[scan] == '\t') ? 4 : 1;
        ++scan;
      }
      i = scan;
      if (i >= src.size()) break;
      if (src[i] == '\r' || src[i] == '\n') {
        if (src[i] == '\r' && i + 1 < src.size() && src[i + 1] == '\n') ++i;
        ++i;
        ++line;
        continue;
      }
      if (src[i] == '#' || (src[i] == '/' && i + 1 < src.size() && src[i + 1] == '/')) {
        while (i < src.size() && src[i] != '\n') ++i;
        continue;
      }
      if (spaces > indents.back()) {
        indents.push_back(spaces);
        push_tok(TokKind::Indent);
      } else {
        while (indents.size() > 1 && spaces < indents.back()) {
          indents.pop_back();
          push_tok(TokKind::Dedent);
        }
        if (spaces != indents.back()) {
          throw VmError("IndentationError at line " + std::to_string(line));
        }
      }
      at_line_start = false;
    }

    char c = src[i];
    if (c == ' ' || c == '\t') {
      ++i;
      continue;
    }
    if (c == '\r' || c == '\n') {
      if (c == '\r' && i + 1 < src.size() && src[i + 1] == '\n') ++i;
      ++i;
      if (paren_depth == 0) {
        if (tokens.empty() || (tokens.back().kind != TokKind::Newline && tokens.back().kind != TokKind::Indent &&
                               tokens.back().kind != TokKind::Dedent)) {
          push_tok(TokKind::Newline);
        }
        at_line_start = true;
      }
      ++line;
      continue;
    }
    if (c == ';' && paren_depth == 0) {
      ++i;
      if (!tokens.empty() && tokens.back().kind != TokKind::Newline) push_tok(TokKind::Newline);
      continue;
    }
    if (c == '#' || (c == '/' && i + 1 < src.size() && src[i + 1] == '/')) {
      while (i < src.size() && src[i] != '\n') ++i;
      continue;
    }
    // Python f-string or raw prefix before quote: f"..." / r"..."
    if ((c == 'r' || c == 'R' || c == 'f' || c == 'F') && i + 1 < src.size() &&
        (src[i + 1] == '\'' || src[i + 1] == '"')) {
      if (c == 'r' || c == 'R') {
        char q = src[i + 1];
        i += 2;
        std::string val;
        while (i < src.size() && src[i] != q) {
          if (src[i] == '\n') ++line;
          val.push_back(src[i++]);
        }
        if (i >= src.size()) throw VmError("Unterminated string literal at line " + std::to_string(line));
        ++i;
        push_tok(TokKind::String, std::move(val));
        continue;
      }
      // Fall through only for non-prefixed strings; skip bare 'f' only isn't safe -> parse string normally
    }

    if (c == '\'' || c == '"') {
      char q = c;
      bool triple = (i + 2 < src.size() && src[i + 1] == q && src[i + 2] == q);
      i += triple ? 3 : 1;
      std::string val;
      bool closed = false;
      while (i < src.size()) {
        if (triple) {
          if (i + 2 < src.size() && src[i] == q && src[i + 1] == q && src[i + 2] == q) {
            i += 3;
            closed = true;
            break;
          }
          if (src[i] == '\n') ++line;
          val.push_back(src[i++]);
        } else {
          if (src[i] == q) {
            ++i;
            closed = true;
            break;
          }
          if (src[i] == '\\' && i + 1 < src.size()) {
            char esc = src[i + 1];
            i += 2;
            switch (esc) {
              case 'n': val.push_back('\n'); break;
              case 'r': val.push_back('\r'); break;
              case 't': val.push_back('\t'); break;
              case '\\': val.push_back('\\'); break;
              case '\'': val.push_back('\''); break;
              case '"': val.push_back('"'); break;
              default: val.push_back(esc); break;
            }
          } else {
            if (src[i] == '\n') throw VmError("Unterminated string at line " + std::to_string(line));
            val.push_back(src[i++]);
          }
        }
      }
      if (!closed) throw VmError("Unterminated string literal at line " + std::to_string(line));
      push_tok(TokKind::String, std::move(val));
      continue;
    }

    if (std::isdigit(static_cast<unsigned char>(c)) ||
        (c == '.' && i + 1 < src.size() && std::isdigit(static_cast<unsigned char>(src[i + 1])))) {
      size_t start = i;
      while (i < src.size() && (std::isdigit(static_cast<unsigned char>(src[i])) || src[i] == '.' ||
                                src[i] == 'e' || src[i] == 'E' ||
                                ((src[i] == '+' || src[i] == '-') && i > start &&
                                 (src[i - 1] == 'e' || src[i - 1] == 'E')))) {
        ++i;
      }
      std::string raw(src.substr(start, i - start));
      char* end = nullptr;
      double val = std::strtod(raw.c_str(), &end);
      if (end != raw.c_str() + raw.size() || !std::isfinite(val)) {
        throw VmError("Invalid numeric literal '" + raw + "' at line " + std::to_string(line));
      }
      push_tok(TokKind::Number, raw, val);
      continue;
    }

    if (std::isalpha(static_cast<unsigned char>(c)) || c == '_') {
      size_t start = i;
      while (i < src.size() && (std::isalnum(static_cast<unsigned char>(src[i])) || src[i] == '_')) ++i;
      std::string w(src.substr(start, i - start));
      if (w == "True" || w == "true") push_tok(TokKind::TrueLit, w);
      else if (w == "False" || w == "false") push_tok(TokKind::FalseLit, w);
      else if (w == "None" || w == "null" || w == "undefined") push_tok(TokKind::NullLit, w);
      else if (w == "if") push_tok(TokKind::KwIf, w);
      else if (w == "elif") push_tok(TokKind::KwElif, w);
      else if (w == "else") push_tok(TokKind::KwElse, w);
      else if (w == "while") push_tok(TokKind::KwWhile, w);
      else if (w == "for") push_tok(TokKind::KwFor, w);
      else if (w == "in") push_tok(TokKind::KwIn, w);
      else if (w == "not") push_tok(TokKind::KwNot, w);
      else if (w == "and") push_tok(TokKind::KwAnd, w);
      else if (w == "or") push_tok(TokKind::KwOr, w);
      else if (w == "def" || w == "function") push_tok(TokKind::KwDef, w);
      else if (w == "return") push_tok(TokKind::KwReturn, w);
      else if (w == "break") push_tok(TokKind::KwBreak, w);
      else if (w == "continue") push_tok(TokKind::KwContinue, w);
      else if (w == "pass") push_tok(TokKind::KwPass, w);
      else if (w == "let" || w == "const" || w == "var") push_tok(TokKind::KwLet, w);
      else push_tok(TokKind::Ident, std::move(w));
      continue;
    }

    auto two = [&](char b) { return i + 1 < src.size() && src[i + 1] == b; };
    switch (c) {
      case '+':
        if (two('=')) { i += 2; push_tok(TokKind::PlusAssign, "+="); }
        else { ++i; push_tok(TokKind::Plus, "+"); }
        break;
      case '-':
        if (two('=')) { i += 2; push_tok(TokKind::MinusAssign, "-="); }
        else { ++i; push_tok(TokKind::Minus, "-"); }
        break;
      case '*':
        if (two('*')) { i += 2; push_tok(TokKind::StarStar, "**"); }
        else if (two('=')) { i += 2; push_tok(TokKind::StarAssign, "*="); }
        else { ++i; push_tok(TokKind::Star, "*"); }
        break;
      case '/':
        if (two('/')) { i += 2; push_tok(TokKind::SlashSlash, "//"); }
        else if (two('=')) { i += 2; push_tok(TokKind::SlashAssign, "/="); }
        else { ++i; push_tok(TokKind::Slash, "/"); }
        break;
      case '%': ++i; push_tok(TokKind::Percent, "%"); break;
      case '=':
        if (two('=')) { i += 2; push_tok(TokKind::Eq, "=="); }
        else { ++i; push_tok(TokKind::Assign, "="); }
        break;
      case '!':
        if (two('=')) { i += 2; push_tok(TokKind::Ne, "!="); }
        else { ++i; push_tok(TokKind::Bang, "!"); }
        break;
      case '<':
        if (two('=')) { i += 2; push_tok(TokKind::Le, "<="); }
        else { ++i; push_tok(TokKind::Lt, "<"); }
        break;
      case '>':
        if (two('=')) { i += 2; push_tok(TokKind::Ge, ">="); }
        else { ++i; push_tok(TokKind::Gt, ">"); }
        break;
      case '&':
        if (two('&')) { i += 2; push_tok(TokKind::AndAnd, "&&"); break; }
        throw VmError("Unexpected '&' at line " + std::to_string(line));
      case '|':
        if (two('|')) { i += 2; push_tok(TokKind::OrOr, "||"); break; }
        throw VmError("Unexpected '|' at line " + std::to_string(line));
      case '(': ++paren_depth; ++i; push_tok(TokKind::LParen, "("); break;
      case ')': if (paren_depth > 0) --paren_depth; ++i; push_tok(TokKind::RParen, ")"); break;
      case '[': ++paren_depth; ++i; push_tok(TokKind::LBracket, "["); break;
      case ']': if (paren_depth > 0) --paren_depth; ++i; push_tok(TokKind::RBracket, "]"); break;
      case '{': ++paren_depth; ++i; push_tok(TokKind::LBrace, "{"); break;
      case '}': if (paren_depth > 0) --paren_depth; ++i; push_tok(TokKind::RBrace, "}"); break;
      case ',': ++i; push_tok(TokKind::Comma, ","); break;
      case ':': ++i; push_tok(TokKind::Colon, ":"); break;
      case '.': ++i; push_tok(TokKind::Dot, "."); break;
      default:
        throw VmError("Unexpected character '" + std::string(1, c) + "' at line " + std::to_string(line));
    }
  }

  if (!tokens.empty() && tokens.back().kind != TokKind::Newline && tokens.back().kind != TokKind::Dedent) {
    push_tok(TokKind::Newline);
  }
  while (indents.size() > 1) {
    indents.pop_back();
    push_tok(TokKind::Dedent);
  }
  push_tok(TokKind::Eof);
  return tokens;
}

class Parser {
 public:
  explicit Parser(std::vector<Token> toks) : toks_(std::move(toks)) {}

  std::shared_ptr<BlockNode> parse_program() {
    auto root = std::make_shared<BlockNode>();
    skip_newlines();
    while (!check(TokKind::Eof)) {
      root->stmts.push_back(parse_stmt());
      skip_newlines();
    }
    return root;
  }

 private:
  std::vector<Token> toks_;
  size_t pos_ = 0;

  const Token& peek(size_t offset = 0) const {
    size_t idx = std::min(pos_ + offset, toks_.size() - 1);
    return toks_[idx];
  }
  bool check(TokKind k) const { return peek().kind == k; }
  const Token& advance() {
    const Token& t = peek();
    if (pos_ + 1 < toks_.size()) ++pos_;
    return t;
  }
  bool match(TokKind k) {
    if (!check(k)) return false;
    advance();
    return true;
  }
  const Token& expect(TokKind k, std::string_view msg) {
    if (!check(k)) {
      throw VmError("SyntaxError (line " + std::to_string(peek().line) + "): " + std::string(msg) +
                    " (got '" + peek().text + "')");
    }
    return advance();
  }
  void skip_newlines() {
    while (match(TokKind::Newline)) {}
  }

  std::shared_ptr<BlockNode> parse_suite() {
    auto block = std::make_shared<BlockNode>();
    if (match(TokKind::Colon)) {
      if (match(TokKind::Newline)) {
        expect(TokKind::Indent, "Expected indented block after ':'");
        while (!check(TokKind::Dedent) && !check(TokKind::Eof)) {
          skip_newlines();
          if (check(TokKind::Dedent) || check(TokKind::Eof)) break;
          block->stmts.push_back(parse_stmt());
          skip_newlines();
        }
        expect(TokKind::Dedent, "Expected dedent");
        return block;
      }
      block->stmts.push_back(parse_simple_stmt());
      return block;
    }
    if (match(TokKind::LBrace)) {
      skip_newlines();
      while (!check(TokKind::RBrace) && !check(TokKind::Eof)) {
        block->stmts.push_back(parse_stmt());
        skip_newlines();
      }
      expect(TokKind::RBrace, "Expected '}'");
      return block;
    }
    throw VmError("SyntaxError (line " + std::to_string(peek().line) + "): Expected ':' or '{' before block");
  }

  std::shared_ptr<StmtNode> parse_stmt() {
    if (check(TokKind::KwIf)) return parse_if();
    if (check(TokKind::KwWhile)) return parse_while();
    if (check(TokKind::KwFor)) return parse_for();
    if (check(TokKind::KwDef)) return parse_def();
    return parse_simple_stmt();
  }

  std::shared_ptr<StmtNode> parse_if() {
    auto st = std::make_shared<StmtNode>();
    st->kind = StmtNode::Kind::If;
    st->line = expect(TokKind::KwIf, "Expected 'if'").line;
    auto cond = parse_expr();
    auto body = parse_suite();
    st->branches.push_back({cond, body});
    skip_newlines();
    while (match(TokKind::KwElif)) {
      auto econd = parse_expr();
      auto ebody = parse_suite();
      st->branches.push_back({econd, ebody});
      skip_newlines();
    }
    if (match(TokKind::KwElse)) {
      if (match(TokKind::KwIf)) {
        auto econd = parse_expr();
        auto ebody = parse_suite();
        st->branches.push_back({econd, ebody});
      } else {
        st->branches.push_back({nullptr, parse_suite()});
      }
    }
    return st;
  }

  std::shared_ptr<StmtNode> parse_while() {
    auto st = std::make_shared<StmtNode>();
    st->kind = StmtNode::Kind::While;
    st->line = expect(TokKind::KwWhile, "Expected 'while'").line;
    st->expr = parse_expr();
    st->body = parse_suite();
    return st;
  }

  std::shared_ptr<StmtNode> parse_for() {
    auto st = std::make_shared<StmtNode>();
    st->kind = StmtNode::Kind::For;
    st->line = expect(TokKind::KwFor, "Expected 'for'").line;
    st->var_name = expect(TokKind::Ident, "Expected loop variable name").text;
    expect(TokKind::KwIn, "Expected 'in'");
    st->expr = parse_expr();
    st->body = parse_suite();
    return st;
  }

  std::shared_ptr<StmtNode> parse_def() {
    auto st = std::make_shared<StmtNode>();
    st->kind = StmtNode::Kind::Def;
    st->line = expect(TokKind::KwDef, "Expected 'def'").line;
    st->var_name = expect(TokKind::Ident, "Expected function name").text;
    expect(TokKind::LParen, "Expected '('");
    if (!check(TokKind::RParen)) {
      do {
        st->params.push_back(expect(TokKind::Ident, "Expected parameter name").text);
      } while (match(TokKind::Comma));
    }
    expect(TokKind::RParen, "Expected ')'");
    st->body = parse_suite();
    return st;
  }

  std::shared_ptr<StmtNode> parse_simple_stmt() {
    int line = peek().line;
    if (match(TokKind::KwPass)) {
      if (!check(TokKind::Dedent) && !check(TokKind::Eof) && !check(TokKind::RBrace)) (void)match(TokKind::Newline);
      auto st = std::make_shared<StmtNode>();
      st->kind = StmtNode::Kind::Pass;
      st->line = line;
      return st;
    }
    if (match(TokKind::KwBreak)) {
      (void)match(TokKind::Newline);
      auto st = std::make_shared<StmtNode>();
      st->kind = StmtNode::Kind::Break;
      st->line = line;
      return st;
    }
    if (match(TokKind::KwContinue)) {
      (void)match(TokKind::Newline);
      auto st = std::make_shared<StmtNode>();
      st->kind = StmtNode::Kind::Continue;
      st->line = line;
      return st;
    }
    if (match(TokKind::KwReturn)) {
      auto st = std::make_shared<StmtNode>();
      st->kind = StmtNode::Kind::Return;
      st->line = line;
      if (!check(TokKind::Newline) && !check(TokKind::Eof) && !check(TokKind::Dedent) && !check(TokKind::RBrace)) {
        st->expr = parse_expr();
      }
      (void)match(TokKind::Newline);
      return st;
    }

    (void)match(TokKind::KwLet);
    auto lhs = parse_expr();
    auto st = std::make_shared<StmtNode>();
    st->line = line;
    if (match(TokKind::Assign)) {
      st->kind = StmtNode::Kind::Assign;
      st->target = lhs;
      st->expr = parse_expr();
    } else if (check(TokKind::PlusAssign) || check(TokKind::MinusAssign) || check(TokKind::StarAssign) ||
               check(TokKind::SlashAssign)) {
      st->kind = StmtNode::Kind::CompoundAssign;
      st->op = advance().text;
      st->target = lhs;
      st->expr = parse_expr();
    } else {
      st->kind = StmtNode::Kind::Expr;
      st->expr = lhs;
    }
    if (!check(TokKind::Dedent) && !check(TokKind::Eof) && !check(TokKind::RBrace)) {
      (void)match(TokKind::Newline);
    }
    return st;
  }

  std::shared_ptr<ExprNode> make_bin(std::string op, std::shared_ptr<ExprNode> a, std::shared_ptr<ExprNode> b, int line) {
    auto n = std::make_shared<ExprNode>();
    n->kind = ExprNode::Kind::Binary;
    n->op = std::move(op);
    n->children = {std::move(a), std::move(b)};
    n->line = line;
    return n;
  }

  std::shared_ptr<ExprNode> parse_expr() { return parse_or(); }

  std::shared_ptr<ExprNode> parse_or() {
    auto left = parse_and();
    while (check(TokKind::KwOr) || check(TokKind::OrOr)) {
      int l = advance().line;
      left = make_bin("or", left, parse_and(), l);
    }
    return left;
  }

  std::shared_ptr<ExprNode> parse_and() {
    auto left = parse_not();
    while (check(TokKind::KwAnd) || check(TokKind::AndAnd)) {
      int l = advance().line;
      left = make_bin("and", left, parse_not(), l);
    }
    return left;
  }

  std::shared_ptr<ExprNode> parse_not() {
    if (check(TokKind::KwNot) || check(TokKind::Bang)) {
      int l = advance().line;
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Unary;
      n->op = "not";
      n->children = {parse_not()};
      n->line = l;
      return n;
    }
    return parse_cmp();
  }

  std::shared_ptr<ExprNode> parse_cmp() {
    auto left = parse_add();
    while (true) {
      if (check(TokKind::Eq) || check(TokKind::Ne) || check(TokKind::Lt) || check(TokKind::Le) ||
          check(TokKind::Gt) || check(TokKind::Ge) || check(TokKind::KwIn)) {
        Token op = advance();
        left = make_bin(op.text, left, parse_add(), op.line);
      } else if (check(TokKind::KwNot) && peek(1).kind == TokKind::KwIn) {
        int l = advance().line;
        advance();
        left = make_bin("not in", left, parse_add(), l);
      } else {
        break;
      }
    }
    return left;
  }

  std::shared_ptr<ExprNode> parse_add() {
    auto left = parse_mul();
    while (check(TokKind::Plus) || check(TokKind::Minus)) {
      Token op = advance();
      left = make_bin(op.text, left, parse_mul(), op.line);
    }
    return left;
  }

  std::shared_ptr<ExprNode> parse_mul() {
    auto left = parse_unary();
    while (check(TokKind::Star) || check(TokKind::Slash) || check(TokKind::SlashSlash) || check(TokKind::Percent)) {
      Token op = advance();
      left = make_bin(op.text, left, parse_unary(), op.line);
    }
    return left;
  }

  std::shared_ptr<ExprNode> parse_unary() {
    if (check(TokKind::Minus) || check(TokKind::Plus)) {
      Token op = advance();
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Unary;
      n->op = op.text;
      n->children = {parse_unary()};
      n->line = op.line;
      return n;
    }
    return parse_pow();
  }

  std::shared_ptr<ExprNode> parse_pow() {
    auto left = parse_postfix();
    if (check(TokKind::StarStar)) {
      int l = advance().line;
      left = make_bin("**", left, parse_unary(), l);
    }
    return left;
  }

  std::shared_ptr<ExprNode> parse_postfix() {
    auto cur = parse_primary();
    while (true) {
      if (match(TokKind::LParen)) {
        auto call = std::make_shared<ExprNode>();
        call->kind = ExprNode::Kind::Call;
        call->line = cur->line;
        call->children = {cur};
        if (!check(TokKind::RParen)) {
          do {
            if (check(TokKind::Comma) || check(TokKind::RParen)) break;
            if (check(TokKind::Ident) && peek(1).kind == TokKind::Assign) {
              std::string kw = advance().text;
              advance();
              call->call_args.push_back({kw, parse_expr()});
            } else {
              call->call_args.push_back({"", parse_expr()});
            }
          } while (match(TokKind::Comma));
        }
        expect(TokKind::RParen, "Expected ')' after arguments");
        cur = call;
      } else if (match(TokKind::LBracket)) {
        auto idx = std::make_shared<ExprNode>();
        idx->kind = ExprNode::Kind::Index;
        idx->line = cur->line;
        idx->children = {cur, parse_expr()};
        expect(TokKind::RBracket, "Expected ']'");
        cur = idx;
      } else if (match(TokKind::Dot)) {
        auto mem = std::make_shared<ExprNode>();
        mem->kind = ExprNode::Kind::Member;
        mem->name = expect(TokKind::Ident, "Expected property or method name").text;
        mem->line = cur->line;
        mem->children = {cur};
        cur = mem;
      } else {
        break;
      }
    }
    return cur;
  }

  std::shared_ptr<ExprNode> parse_primary() {
    const Token& t = peek();
    if (match(TokKind::Number)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Literal;
      n->literal = Json(t.num_val);
      n->line = t.line;
      return n;
    }
    if (match(TokKind::String)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Literal;
      n->literal = Json(t.text);
      n->line = t.line;
      return n;
    }
    if (match(TokKind::TrueLit)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Literal;
      n->literal = Json(true);
      n->line = t.line;
      return n;
    }
    if (match(TokKind::FalseLit)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Literal;
      n->literal = Json(false);
      n->line = t.line;
      return n;
    }
    if (match(TokKind::NullLit)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Literal;
      n->literal = Json(nullptr);
      n->line = t.line;
      return n;
    }
    if (match(TokKind::Ident)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Var;
      n->name = t.text;
      n->line = t.line;
      return n;
    }
    if (match(TokKind::LParen)) {
      auto inner = parse_expr();
      expect(TokKind::RParen, "Expected ')'");
      return inner;
    }
    if (match(TokKind::LBracket)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::List;
      n->line = t.line;
      if (!check(TokKind::RBracket)) {
        do {
          if (check(TokKind::RBracket)) break;
          n->children.push_back(parse_expr());
        } while (match(TokKind::Comma));
      }
      expect(TokKind::RBracket, "Expected ']'");
      return n;
    }
    if (match(TokKind::LBrace)) {
      auto n = std::make_shared<ExprNode>();
      n->kind = ExprNode::Kind::Dict;
      n->line = t.line;
      if (!check(TokKind::RBrace)) {
        do {
          if (check(TokKind::RBrace)) break;
          std::string key;
          if (check(TokKind::String) || check(TokKind::Ident)) key = advance().text;
          else throw VmError("SyntaxError (line " + std::to_string(peek().line) + "): Expected dict key");
          expect(TokKind::Colon, "Expected ':' in dict literal");
          n->dict_entries.emplace_back(std::move(key), parse_expr());
        } while (match(TokKind::Comma));
      }
      expect(TokKind::RBrace, "Expected '}'");
      return n;
    }
    throw VmError("SyntaxError (line " + std::to_string(t.line) + "): Unexpected token '" + t.text + "'");
  }
};

std::string json_to_display(const Json& v) {
  if (v.is_string()) return v.as_string();
  if (v.is_null()) return "None";
  if (v.is_bool()) return v.as_bool() ? "True" : "False";
  return v.dump();
}

bool is_truthy(const Json& v) {
  if (v.is_null()) return false;
  if (v.is_bool()) return v.as_bool();
  if (v.is_number()) return v.as_number() != 0.0;
  if (v.is_string()) return !v.as_string().empty();
  if (v.is_array()) return !v.as_array().empty();
  if (v.is_object()) return !v.as_object().empty();
  return false;
}

bool json_equal(const Json& a, const Json& b) {
  if (a.is_null() && b.is_null()) return true;
  if (a.is_bool() && b.is_bool()) return a.as_bool() == b.as_bool();
  if (a.is_number() && b.is_number()) return a.as_number() == b.as_number();
  if (a.is_string() && b.is_string()) return a.as_string() == b.as_string();
  return a.dump() == b.dump();
}

class EmbeddedCodeVm {
 public:
  CodeExecutionOutcome execute(const CodeExecutionRequest& req) {
    CodeExecutionOutcome out;
    current_req_ = &req;
    stdout_buf_.str("");
    stdout_buf_.clear();
    ops_ = 0;

    try {
      auto toks = tokenize(req.code);
      Parser parser(std::move(toks));
      auto program = parser.parse_program();
      auto global_scope = std::make_shared<Scope>();
      global_scope->vars = &globals_;
      run_block(*program, *global_scope);
      out.ok = true;
      out.stdout_text = stdout_buf_.str();
    } catch (const FinalResultSignal& fin) {
      out.ok = true;
      out.has_final_result = true;
      out.result_json = fin.value.dump();
      out.stdout_text = stdout_buf_.str();
    } catch (const VmError& err) {
      out.ok = false;
      out.stdout_text = stdout_buf_.str();
      out.error_message = err.what();
    } catch (const std::exception& exc) {
      out.ok = false;
      out.stdout_text = stdout_buf_.str();
      out.error_message = exc.what();
    }

    current_req_ = nullptr;
    return out;
  }

 private:
  struct Scope {
    std::map<std::string, Json, std::less<>>* vars = nullptr;
    std::map<std::string, Json, std::less<>> owned;
    Scope* parent = nullptr;

    std::map<std::string, Json, std::less<>>& map_ref() { return vars ? *vars : owned; }
  };

  std::map<std::string, Json, std::less<>> globals_;
  std::map<std::string, UserFunction, std::less<>> functions_;
  const CodeExecutionRequest* current_req_ = nullptr;
  std::ostringstream stdout_buf_;
  size_t ops_ = 0;
  size_t depth_ = 0;
  static constexpr size_t kMaxOps = 100000;
  static constexpr size_t kMaxDepth = 64;

  void tick(int line) {
    if (++ops_ > kMaxOps) {
      throw VmError("ExecutionLimitExceeded (line " + std::to_string(line) + "): step budget (" +
                    std::to_string(kMaxOps) + ") reached");
    }
  }

  Json* lookup_var_mut(const std::string& name, Scope& scope) {
    for (Scope* s = &scope; s != nullptr; s = s->parent) {
      auto& m = s->map_ref();
      if (auto it = m.find(name); it != m.end()) return &it->second;
    }
    return nullptr;
  }

  void run_block(const BlockNode& block, Scope& scope) {
    for (const auto& st : block.stmts) {
      run_stmt(*st, scope);
    }
  }

  void run_stmt(const StmtNode& st, Scope& scope) {
    tick(st.line);
    switch (st.kind) {
      case StmtNode::Kind::Pass: return;
      case StmtNode::Kind::Break: throw BreakSignal{};
      case StmtNode::Kind::Continue: throw ContinueSignal{};
      case StmtNode::Kind::Return: {
        Json val = st.expr ? eval_expr(*st.expr, scope) : Json(nullptr);
        throw ReturnSignal{std::move(val)};
      }
      case StmtNode::Kind::Expr:
        (void)eval_expr(*st.expr, scope);
        return;
      case StmtNode::Kind::Def: {
        functions_[st.var_name] = UserFunction{.name = st.var_name, .params = st.params, .body = st.body};
        return;
      }
      case StmtNode::Kind::Assign: {
        Json val = eval_expr(*st.expr, scope);
        assign_target(*st.target, std::move(val), scope);
        return;
      }
      case StmtNode::Kind::CompoundAssign: {
        Json cur = eval_expr(*st.target, scope);
        Json rhs = eval_expr(*st.expr, scope);
        std::string bin_op = st.op.substr(0, 1);
        Json next = apply_binary(bin_op, cur, rhs, st.line);
        assign_target(*st.target, std::move(next), scope);
        return;
      }
      case StmtNode::Kind::If: {
        for (const auto& br : st.branches) {
          if (!br.cond || is_truthy(eval_expr(*br.cond, scope))) {
            run_block(*br.body, scope);
            return;
          }
        }
        return;
      }
      case StmtNode::Kind::While: {
        while (is_truthy(eval_expr(*st.expr, scope))) {
          tick(st.line);
          try {
            run_block(*st.body, scope);
          } catch (const ContinueSignal&) {
            continue;
          } catch (const BreakSignal&) {
            break;
          }
        }
        return;
      }
      case StmtNode::Kind::For: {
        Json seq = eval_expr(*st.expr, scope);
        std::vector<Json> items;
        if (seq.is_array()) items = seq.as_array();
        else if (seq.is_object()) {
          for (const auto& [k, _] : seq.as_object()) items.emplace_back(k);
        } else if (seq.is_string()) {
          for (char ch : seq.as_string()) items.emplace_back(std::string(1, ch));
        } else {
          throw VmError("TypeError (line " + std::to_string(st.line) + "): object is not iterable");
        }
        for (auto& item : items) {
          tick(st.line);
          scope.map_ref()[st.var_name] = std::move(item);
          try {
            run_block(*st.body, scope);
          } catch (const ContinueSignal&) {
            continue;
          } catch (const BreakSignal&) {
            break;
          }
        }
        return;
      }
    }
  }

  void assign_target(const ExprNode& target, Json val, Scope& scope) {
    if (target.kind == ExprNode::Kind::Var) {
      scope.map_ref()[target.name] = std::move(val);
      return;
    }
    if (target.kind == ExprNode::Kind::Index) {
      Json key = eval_expr(*target.children[1], scope);
      Json* container = resolve_lvalue(*target.children[0], scope);
      if (container->is_object()) {
        container->as_object_mut()[json_to_display(key)] = std::move(val);
        return;
      }
      if (container->is_array() && key.is_number()) {
        auto& arr = container->as_array_mut();
        int64_t idx = key.as_int(0);
        if (idx < 0) idx += static_cast<int64_t>(arr.size());
        if (idx < 0 || static_cast<size_t>(idx) >= arr.size()) {
          throw VmError("IndexError (line " + std::to_string(target.line) + "): list index out of range");
        }
        arr[static_cast<size_t>(idx)] = std::move(val);
        return;
      }
      throw VmError("TypeError (line " + std::to_string(target.line) + "): target does not support item assignment");
    }
    if (target.kind == ExprNode::Kind::Member) {
      Json* container = resolve_lvalue(*target.children[0], scope);
      if (!container->is_object()) {
        throw VmError("AttributeError (line " + std::to_string(target.line) + "): cannot set property on non-dict");
      }
      container->as_object_mut()[target.name] = std::move(val);
      return;
    }
    throw VmError("SyntaxError (line " + std::to_string(target.line) + "): cannot assign to expression");
  }

  Json* resolve_lvalue(const ExprNode& node, Scope& scope) {
    if (node.kind == ExprNode::Kind::Var) {
      if (Json* p = lookup_var_mut(node.name, scope)) return p;
      throw VmError("NameError (line " + std::to_string(node.line) + "): '" + node.name + "' is not defined");
    }
    if (node.kind == ExprNode::Kind::Index) {
      Json* base = resolve_lvalue(*node.children[0], scope);
      Json key = eval_expr(*node.children[1], scope);
      if (base->is_object()) return &base->as_object_mut()[json_to_display(key)];
      if (base->is_array() && key.is_number()) {
        auto& arr = base->as_array_mut();
        int64_t idx = key.as_int(0);
        if (idx < 0) idx += static_cast<int64_t>(arr.size());
        if (idx >= 0 && static_cast<size_t>(idx) < arr.size()) return &arr[static_cast<size_t>(idx)];
      }
    }
    if (node.kind == ExprNode::Kind::Member) {
      Json* base = resolve_lvalue(*node.children[0], scope);
      if (base->is_object()) return &base->as_object_mut()[node.name];
    }
    throw VmError("TypeError (line " + std::to_string(node.line) + "): invalid assignment target");
  }

  Json invoke_tool_bridge(const std::string& tool_name, const Json& args, int line) {
    if (!current_req_ || !current_req_->call_tool) {
      throw VmError("RuntimeError (line " + std::to_string(line) + "): no Layer [T] tool bridge attached");
    }
    auto res = current_req_->call_tool(tool_name, args);
    if (!res) {
      throw VmError("ToolError (line " + std::to_string(line) + "): " + res.error().message);
    }
    if (auto parsed = Json::parse(*res)) return *parsed;
    return Json(*res);
  }

  Json eval_expr(const ExprNode& e, Scope& scope) {
    tick(e.line);
    switch (e.kind) {
      case ExprNode::Kind::Literal: return e.literal;
      case ExprNode::Kind::Var: {
        if (Json* p = lookup_var_mut(e.name, scope)) return *p;
        if (e.name == "self" || e.name == "agent" || e.name == "tools") {
          Json proxy = Json::object();
          proxy["__liate_proxy__"] = Json(true);
          return proxy;
        }
        throw VmError("NameError (line " + std::to_string(e.line) + "): name '" + e.name + "' is not defined");
      }
      case ExprNode::Kind::List: {
        Json arr = Json::array();
        for (const auto& c : e.children) arr.push_back(eval_expr(*c, scope));
        return arr;
      }
      case ExprNode::Kind::Dict: {
        Json obj = Json::object();
        for (const auto& [k, v] : e.dict_entries) obj[k] = eval_expr(*v, scope);
        return obj;
      }
      case ExprNode::Kind::Unary: {
        Json v = eval_expr(*e.children[0], scope);
        if (e.op == "not") return Json(!is_truthy(v));
        if (e.op == "-") return Json(-v.as_number(0.0));
        if (e.op == "+") return Json(v.as_number(0.0));
        return v;
      }
      case ExprNode::Kind::Binary: {
        if (e.op == "and") {
          Json a = eval_expr(*e.children[0], scope);
          return is_truthy(a) ? eval_expr(*e.children[1], scope) : a;
        }
        if (e.op == "or") {
          Json a = eval_expr(*e.children[0], scope);
          return is_truthy(a) ? a : eval_expr(*e.children[1], scope);
        }
        Json a = eval_expr(*e.children[0], scope);
        Json b = eval_expr(*e.children[1], scope);
        return apply_binary(e.op, a, b, e.line);
      }
      case ExprNode::Kind::Index: {
        Json base = eval_expr(*e.children[0], scope);
        Json key = eval_expr(*e.children[1], scope);
        if (base.is_object()) {
          std::string k = json_to_display(key);
          if (const Json* f = base.find(k)) return *f;
          throw VmError("KeyError (line " + std::to_string(e.line) + "): '" + k + "'");
        }
        if (base.is_array() && key.is_number()) {
          const auto& arr = base.as_array();
          int64_t idx = key.as_int(0);
          if (idx < 0) idx += static_cast<int64_t>(arr.size());
          if (idx < 0 || static_cast<size_t>(idx) >= arr.size()) {
            throw VmError("IndexError (line " + std::to_string(e.line) + "): list index out of range");
          }
          return arr[static_cast<size_t>(idx)];
        }
        if (base.is_string() && key.is_number()) {
          const auto& s = base.as_string();
          int64_t idx = key.as_int(0);
          if (idx < 0) idx += static_cast<int64_t>(s.size());
          if (idx < 0 || static_cast<size_t>(idx) >= s.size()) {
            throw VmError("IndexError (line " + std::to_string(e.line) + "): string index out of range");
          }
          return Json(std::string(1, s[static_cast<size_t>(idx)]));
        }
        throw VmError("TypeError (line " + std::to_string(e.line) + "): object is not subscriptable");
      }
      case ExprNode::Kind::Member: {
        Json base = eval_expr(*e.children[0], scope);
        if (base.is_object()) {
          if (const Json* f = base.find(e.name)) return *f;
          if (e.name == "length") return Json(static_cast<int64_t>(base.as_object().size()));
        } else if (base.is_array() && e.name == "length") {
          return Json(static_cast<int64_t>(base.as_array().size()));
        } else if (base.is_string() && e.name == "length") {
          return Json(static_cast<int64_t>(base.as_string().size()));
        }
        throw VmError("AttributeError (line " + std::to_string(e.line) + "): no attribute '" + e.name + "'");
      }
      case ExprNode::Kind::Call: return eval_call(e, scope);
    }
    return Json(nullptr);
  }

  Json eval_call(const ExprNode& call, Scope& scope) {
    std::vector<Json> pos_args;
    Json kw_args = Json::object();
    for (const auto& a : call.call_args) {
      Json v = eval_expr(*a.val, scope);
      if (a.kw.empty()) pos_args.push_back(std::move(v));
      else kw_args[a.kw] = std::move(v);
    }

    const ExprNode& callee = *call.children[0];
    // Handle proxy / container method calls: self.math(...), self.call_tool(...), list.append(...), str.lower()
    if (callee.kind == ExprNode::Kind::Member) {
      const ExprNode& obj_expr = *callee.children[0];
      if (obj_expr.kind == ExprNode::Kind::Var &&
          (obj_expr.name == "self" || obj_expr.name == "agent" || obj_expr.name == "tools")) {
        if (callee.name == "doc") {
          std::string t = pos_args.empty() ? "" : json_to_display(pos_args[0]);
          return Json(current_req_ && current_req_->doc_lookup ? current_req_->doc_lookup(t) : "");
        }
        if (callee.name == "call_tool") {
          if (pos_args.empty()) throw VmError("TypeError: call_tool(name, args) requires tool name");
          std::string tname = json_to_display(pos_args[0]);
          Json targs = pos_args.size() >= 2 ? pos_args[1] : kw_args;
          return invoke_tool_bridge(tname, targs, call.line);
        }
        Json targs = (!pos_args.empty() && pos_args[0].is_object()) ? pos_args[0] : kw_args;
        return invoke_tool_bridge(callee.name, targs, call.line);
      }
      // String & List & Dict convenience methods
      if (callee.name == "append" && obj_expr.kind == ExprNode::Kind::Var) {
        if (Json* p = lookup_var_mut(obj_expr.name, scope); p && p->is_array() && !pos_args.empty()) {
          p->push_back(pos_args[0]);
          return Json(nullptr);
        }
      }
      Json target_val = eval_expr(obj_expr, scope);
      if (target_val.is_string()) {
        std::string s = target_val.as_string();
        if (callee.name == "lower") {
          std::transform(s.begin(), s.end(), s.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
          return Json(s);
        }
        if (callee.name == "upper") {
          std::transform(s.begin(), s.end(), s.begin(), [](unsigned char ch) { return static_cast<char>(std::toupper(ch)); });
          return Json(s);
        }
        if (callee.name == "strip" || callee.name == "trim") {
          size_t a = 0, b = s.size();
          while (a < b && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
          while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
          return Json(s.substr(a, b - a));
        }
      } else if (target_val.is_object()) {
        if (callee.name == "get" && !pos_args.empty()) {
          std::string k = json_to_display(pos_args[0]);
          if (const Json* f = target_val.find(k)) return *f;
          return pos_args.size() >= 2 ? pos_args[1] : Json(nullptr);
        }
        if (callee.name == "keys") {
          Json arr = Json::array();
          for (const auto& [k, _] : target_val.as_object()) arr.push_back(Json(k));
          return arr;
        }
      }
      throw VmError("AttributeError (line " + std::to_string(call.line) + "): unsupported method '" + callee.name + "'");
    }

    if (callee.kind != ExprNode::Kind::Var) {
      throw VmError("TypeError (line " + std::to_string(call.line) + "): expression is not callable");
    }

    const std::string& fn = callee.name;
    if (fn == "return_result") {
      Json ret = !pos_args.empty() ? pos_args[0] : (kw_args.as_object().empty() ? Json(nullptr) : kw_args);
      throw FinalResultSignal{std::move(ret)};
    }
    if (fn == "doc") {
      std::string t = pos_args.empty() ? "" : json_to_display(pos_args[0]);
      return Json(current_req_ && current_req_->doc_lookup ? current_req_->doc_lookup(t) : "");
    }
    if (fn == "print") {
      for (size_t idx = 0; idx < pos_args.size(); ++idx) {
        if (idx > 0) stdout_buf_ << ' ';
        stdout_buf_ << json_to_display(pos_args[idx]);
      }
      stdout_buf_ << '\n';
      return Json(nullptr);
    }
    if (fn == "len") {
      if (pos_args.empty()) throw VmError("TypeError: len() takes 1 argument");
      const Json& x = pos_args[0];
      if (x.is_array()) return Json(static_cast<int64_t>(x.as_array().size()));
      if (x.is_object()) return Json(static_cast<int64_t>(x.as_object().size()));
      if (x.is_string()) return Json(static_cast<int64_t>(x.as_string().size()));
      throw VmError("TypeError: object has no len()");
    }
    if (fn == "str") return Json(pos_args.empty() ? std::string("") : json_to_display(pos_args[0]));
    if (fn == "int") {
      if (pos_args.empty()) return Json(0);
      if (pos_args[0].is_number()) return Json(static_cast<int64_t>(pos_args[0].as_number()));
      if (pos_args[0].is_bool()) return Json(pos_args[0].as_bool() ? 1 : 0);
      if (pos_args[0].is_string()) return Json(static_cast<int64_t>(std::strtoll(pos_args[0].as_string().c_str(), nullptr, 10)));
      throw VmError("ValueError: cannot convert to int");
    }
    if (fn == "float") {
      if (pos_args.empty()) return Json(0.0);
      if (pos_args[0].is_number()) return pos_args[0];
      if (pos_args[0].is_string()) return Json(std::strtod(pos_args[0].as_string().c_str(), nullptr));
      throw VmError("ValueError: cannot convert to float");
    }
    if (fn == "bool") return Json(pos_args.empty() ? false : is_truthy(pos_args[0]));
    if (fn == "abs" && !pos_args.empty()) return Json(std::abs(pos_args[0].as_number(0.0)));
    if (fn == "round" && !pos_args.empty()) {
      int digits = pos_args.size() >= 2 ? static_cast<int>(pos_args[1].as_int(0)) : 0;
      double factor = std::pow(10.0, digits);
      return Json(std::round(pos_args[0].as_number(0.0) * factor) / factor);
    }
    if (fn == "sum" && !pos_args.empty() && pos_args[0].is_array()) {
      double acc = 0.0;
      for (const auto& item : pos_args[0].as_array()) acc += item.as_number(0.0);
      return Json(acc);
    }
    if (fn == "min" || fn == "max") {
      const auto& items = (pos_args.size() == 1 && pos_args[0].is_array()) ? pos_args[0].as_array() : pos_args;
      if (items.empty()) throw VmError("ValueError: empty sequence");
      double best = items[0].as_number(0.0);
      for (size_t k = 1; k < items.size(); ++k) {
        double v = items[k].as_number(0.0);
        best = (fn == "min") ? std::min(best, v) : std::max(best, v);
      }
      return Json(best);
    }
    if (fn == "range") {
      int64_t start = 0, stop = 0, step = 1;
      if (pos_args.size() == 1) stop = pos_args[0].as_int(0);
      else if (pos_args.size() == 2) { start = pos_args[0].as_int(0); stop = pos_args[1].as_int(0); }
      else if (pos_args.size() >= 3) {
        start = pos_args[0].as_int(0);
        stop = pos_args[1].as_int(0);
        step = pos_args[2].as_int(1);
      }
      if (step == 0) throw VmError("ValueError: range() step cannot be zero");
      Json arr = Json::array();
      for (int64_t cur = start; (step > 0 ? cur < stop : cur > stop) && arr.as_array().size() < 10000; cur += step) {
        arr.push_back(Json(cur));
      }
      return arr;
    }
    if (fn == "json_parse" && !pos_args.empty()) {
      auto parsed = Json::parse(pos_args[0].as_string_or(""));
      if (!parsed) throw VmError(parsed.error().message);
      return *parsed;
    }
    if (fn == "json_stringify" && !pos_args.empty()) {
      return Json(pos_args[0].dump());
    }

    if (auto it = functions_.find(fn); it != functions_.end()) {
      if (depth_ >= kMaxDepth) {
        throw VmError("RecursionError: maximum call depth exceeded");
      }
      struct DepthGuard {
        size_t& d;
        explicit DepthGuard(size_t& ref) : d(ref) { ++d; }
        ~DepthGuard() { --d; }
      } dg(depth_);

      Scope fn_scope;
      Scope root_scope;
      root_scope.vars = &globals_;
      fn_scope.parent = &root_scope;
      for (size_t idx = 0; idx < it->second.params.size(); ++idx) {
        const std::string& p = it->second.params[idx];
        if (idx < pos_args.size()) fn_scope.owned[p] = pos_args[idx];
        else if (const Json* kwv = kw_args.find(p)) fn_scope.owned[p] = *kwv;
        else fn_scope.owned[p] = Json(nullptr);
      }
      try {
        run_block(*it->second.body, fn_scope);
      } catch (ReturnSignal& ret) {
        return std::move(ret.value);
      }
      return Json(nullptr);
    }

    throw VmError("NameError (line " + std::to_string(call.line) + "): function '" + fn + "' is not defined");
  }

  Json apply_binary(const std::string& op, const Json& a, const Json& b, int line) {
    if (op == "==") return Json(json_equal(a, b));
    if (op == "!=") return Json(!json_equal(a, b));
    if (op == "in" || op == "not in") {
      bool found = false;
      if (b.is_string() && a.is_string()) {
        found = b.as_string().find(a.as_string()) != std::string::npos;
      } else if (b.is_object()) {
        found = b.contains(json_to_display(a));
      } else if (b.is_array()) {
        for (const auto& item : b.as_array()) {
          if (json_equal(a, item)) { found = true; break; }
        }
      } else {
        throw VmError("TypeError (line " + std::to_string(line) + "): argument of 'in' is not iterable");
      }
      return Json(op == "in" ? found : !found);
    }

    if (op == "+") {
      if (a.is_string() && b.is_string()) return Json(a.as_string() + b.as_string());
      if (a.is_array() && b.is_array()) {
        Json out = a;
        for (const auto& item : b.as_array()) out.push_back(item);
        return out;
      }
      if (a.is_number() && b.is_number()) return Json(a.as_number() + b.as_number());
      throw VmError("TypeError (line " + std::to_string(line) + "): unsupported operand types for '+'");
    }
    if (op == "*") {
      if (a.is_string() && b.is_number()) {
        std::string out;
        int64_t n = std::clamp<int64_t>(b.as_int(0), 0, 10000);
        for (int64_t k = 0; k < n; ++k) out += a.as_string();
        return Json(out);
      }
      if (a.is_number() && b.is_number()) return Json(a.as_number() * b.as_number());
      throw VmError("TypeError (line " + std::to_string(line) + "): unsupported operand types for '*'");
    }

    if (op == "<" || op == "<=" || op == ">" || op == ">=") {
      if (a.is_string() && b.is_string()) {
        if (op == "<") return Json(a.as_string() < b.as_string());
        if (op == "<=") return Json(a.as_string() <= b.as_string());
        if (op == ">") return Json(a.as_string() > b.as_string());
        return Json(a.as_string() >= b.as_string());
      }
    }

    if (!a.is_number() || !b.is_number()) {
      throw VmError("TypeError (line " + std::to_string(line) + "): expected numeric operands for '" + op + "'");
    }
    double x = a.as_number();
    double y = b.as_number();
    if (op == "-") return Json(x - y);
    if (op == "/") {
      if (y == 0.0) throw VmError("ZeroDivisionError (line " + std::to_string(line) + ")");
      return Json(x / y);
    }
    if (op == "//") {
      if (y == 0.0) throw VmError("ZeroDivisionError (line " + std::to_string(line) + ")");
      return Json(std::floor(x / y));
    }
    if (op == "%") {
      if (y == 0.0) throw VmError("ZeroDivisionError (line " + std::to_string(line) + ")");
      return Json(std::fmod(x, y));
    }
    if (op == "**") return Json(std::pow(x, y));
    if (op == "<") return Json(x < y);
    if (op == "<=") return Json(x <= y);
    if (op == ">") return Json(x > y);
    if (op == ">=") return Json(x >= y);
    throw VmError("RuntimeError: unknown binary operator '" + op + "'");
  }
};

}  // namespace

CodeExecutorFn CodeActRuntime::create_embedded_executor() {
  auto vm = std::make_shared<EmbeddedCodeVm>();
  return [vm](const CodeExecutionRequest& req) { return vm->execute(req); };
}

}  // namespace liate
