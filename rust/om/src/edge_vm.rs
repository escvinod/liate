use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

pub type EdgeToolFuture<'a> = Pin<Box<dyn Future<Output = Result<String, String>> + 'a>>;

pub trait EdgeHostBridge {
    fn call_tool<'a>(&'a self, name: String, args: Value) -> EdgeToolFuture<'a>;
    fn doc_lookup(&self, target: &str) -> String;
}

#[derive(Debug, Clone)]
pub struct EdgeCodeOutcome {
    pub ok: bool,
    pub stdout: String,
    pub has_final: bool,
    pub result_json: Option<Value>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
enum TokKind {
    Eof,
    Newline,
    Indent,
    Dedent,
    Num(f64),
    Str(String),
    Ident(String),
    Bool(bool),
    Null,
    If,
    Elif,
    Else,
    While,
    For,
    In,
    Not,
    And,
    Or,
    Def,
    Return,
    Break,
    Continue,
    Pass,
    Let,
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
    LParen,
    RParen,
    LBracket,
    RBracket,
    LBrace,
    RBrace,
    Comma,
    Colon,
    Dot,
}

#[derive(Debug, Clone)]
struct Tok {
    kind: TokKind,
    line: usize,
}

fn tokenize(src: &str) -> Result<Vec<Tok>, String> {
    let bytes = src.as_bytes();
    let mut toks = Vec::new();
    let mut indents = vec![0usize];
    let mut paren_depth = 0usize;
    let mut line = 1usize;
    let mut i = 0usize;
    let mut at_start = true;

    while i < bytes.len() {
        if at_start && paren_depth == 0 {
            let mut spaces = 0usize;
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                spaces += if bytes[i] == b'\t' { 4 } else { 1 };
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            if bytes[i] == b'\r' || bytes[i] == b'\n' {
                if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    i += 1;
                }
                i += 1;
                line += 1;
                continue;
            }
            if bytes[i] == b'#' || (bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/') {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if spaces > *indents.last().unwrap() {
                indents.push(spaces);
                toks.push(Tok { kind: TokKind::Indent, line });
            } else {
                while indents.len() > 1 && spaces < *indents.last().unwrap() {
                    indents.pop();
                    toks.push(Tok { kind: TokKind::Dedent, line });
                }
                if spaces != *indents.last().unwrap() {
                    return Err(format!("IndentationError at line {line}"));
                }
            }
            at_start = false;
        }

        let b = bytes[i];
        if b == b' ' || b == b'\t' {
            i += 1;
            continue;
        }
        if b == b'\r' || b == b'\n' {
            if b == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                i += 1;
            }
            i += 1;
            if paren_depth == 0 {
                if !matches!(
                    toks.last().map(|t| &t.kind),
                    None | Some(TokKind::Newline | TokKind::Indent | TokKind::Dedent)
                ) {
                    toks.push(Tok { kind: TokKind::Newline, line });
                }
                at_start = true;
            }
            line += 1;
            continue;
        }
        if b == b';' && paren_depth == 0 {
            i += 1;
            if !matches!(toks.last().map(|t| &t.kind), None | Some(TokKind::Newline)) {
                toks.push(Tok { kind: TokKind::Newline, line });
            }
            continue;
        }
        if b == b'#' || (b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/') {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if b == b'\'' || b == b'"' {
            let q = b;
            let triple = i + 2 < bytes.len() && bytes[i + 1] == q && bytes[i + 2] == q;
            i += if triple { 3 } else { 1 };
            let mut s = String::new();
            let mut closed = false;
            while i < bytes.len() {
                if triple {
                    if i + 2 < bytes.len() && bytes[i] == q && bytes[i + 1] == q && bytes[i + 2] == q {
                        i += 3;
                        closed = true;
                        break;
                    }
                    if bytes[i] == b'\n' {
                        line += 1;
                    }
                    s.push(bytes[i] as char);
                    i += 1;
                } else if bytes[i] == q {
                    i += 1;
                    closed = true;
                    break;
                } else if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    let esc = bytes[i + 1];
                    i += 2;
                    match esc {
                        b'n' => s.push('\n'),
                        b'r' => s.push('\r'),
                        b't' => s.push('\t'),
                        b'\\' => s.push('\\'),
                        b'\'' => s.push('\''),
                        b'"' => s.push('"'),
                        other => s.push(other as char),
                    }
                } else {
                    if bytes[i] == b'\n' {
                        return Err(format!("Unterminated string at line {line}"));
                    }
                    s.push(bytes[i] as char);
                    i += 1;
                }
            }
            if !closed {
                return Err(format!("Unterminated string at line {line}"));
            }
            toks.push(Tok { kind: TokKind::Str(s), line });
            continue;
        }

        if b.is_ascii_digit() || (b == b'.' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit()) {
            let start = i;
            while i < bytes.len()
                && (bytes[i].is_ascii_digit()
                    || bytes[i] == b'.'
                    || bytes[i] == b'e'
                    || bytes[i] == b'E'
                    || ((bytes[i] == b'+' || bytes[i] == b'-')
                        && i > start
                        && (bytes[i - 1] == b'e' || bytes[i - 1] == b'E')))
            {
                i += 1;
            }
            let raw = &src[start..i];
            let n: f64 = raw
                .parse()
                .map_err(|_| format!("Invalid number '{raw}' at line {line}"))?;
            toks.push(Tok { kind: TokKind::Num(n), line });
            continue;
        }

        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let w = &src[start..i];
            let kind = match w {
                "True" | "true" => TokKind::Bool(true),
                "False" | "false" => TokKind::Bool(false),
                "None" | "null" | "undefined" => TokKind::Null,
                "if" => TokKind::If,
                "elif" => TokKind::Elif,
                "else" => TokKind::Else,
                "while" => TokKind::While,
                "for" => TokKind::For,
                "in" => TokKind::In,
                "not" => TokKind::Not,
                "and" => TokKind::And,
                "or" => TokKind::Or,
                "def" | "function" => TokKind::Def,
                "return" => TokKind::Return,
                "break" => TokKind::Break,
                "continue" => TokKind::Continue,
                "pass" => TokKind::Pass,
                "let" | "const" | "var" => TokKind::Let,
                _ => TokKind::Ident(w.to_string()),
            };
            toks.push(Tok { kind, line });
            continue;
        }

        let two = |ch: u8| i + 1 < bytes.len() && bytes[i + 1] == ch;
        let kind = match b {
            b'+' if two(b'=') => { i += 2; TokKind::PlusAssign }
            b'+' => { i += 1; TokKind::Plus }
            b'-' if two(b'=') => { i += 2; TokKind::MinusAssign }
            b'-' => { i += 1; TokKind::Minus }
            b'*' if two(b'*') => { i += 2; TokKind::StarStar }
            b'*' if two(b'=') => { i += 2; TokKind::StarAssign }
            b'*' => { i += 1; TokKind::Star }
            b'/' if two(b'/') => { i += 2; TokKind::SlashSlash }
            b'/' if two(b'=') => { i += 2; TokKind::SlashAssign }
            b'/' => { i += 1; TokKind::Slash }
            b'%' => { i += 1; TokKind::Percent }
            b'=' if two(b'=') => { i += 2; TokKind::Eq }
            b'=' => { i += 1; TokKind::Assign }
            b'!' if two(b'=') => { i += 2; TokKind::Ne }
            b'!' => { i += 1; TokKind::Not }
            b'<' if two(b'=') => { i += 2; TokKind::Le }
            b'<' => { i += 1; TokKind::Lt }
            b'>' if two(b'=') => { i += 2; TokKind::Ge }
            b'>' => { i += 1; TokKind::Gt }
            b'&' if two(b'&') => { i += 2; TokKind::And }
            b'|' if two(b'|') => { i += 2; TokKind::Or }
            b'(' => { paren_depth += 1; i += 1; TokKind::LParen }
            b')' => { paren_depth = paren_depth.saturating_sub(1); i += 1; TokKind::RParen }
            b'[' => { paren_depth += 1; i += 1; TokKind::LBracket }
            b']' => { paren_depth = paren_depth.saturating_sub(1); i += 1; TokKind::RBracket }
            b'{' => { paren_depth += 1; i += 1; TokKind::LBrace }
            b'}' => { paren_depth = paren_depth.saturating_sub(1); i += 1; TokKind::RBrace }
            b',' => { i += 1; TokKind::Comma }
            b':' => { i += 1; TokKind::Colon }
            b'.' => { i += 1; TokKind::Dot }
            other => return Err(format!("Unexpected character '{}' at line {line}", other as char)),
        };
        toks.push(Tok { kind, line });
    }

    if !matches!(
        toks.last().map(|t| &t.kind),
        None | Some(TokKind::Newline | TokKind::Dedent)
    ) {
        toks.push(Tok { kind: TokKind::Newline, line });
    }
    while indents.len() > 1 {
        indents.pop();
        toks.push(Tok { kind: TokKind::Dedent, line });
    }
    toks.push(Tok { kind: TokKind::Eof, line });
    Ok(toks)
}

#[derive(Debug, Clone)]
struct ArgSpec {
    kw: Option<String>,
    expr: Expr,
}

#[derive(Debug, Clone)]
enum Expr {
    Lit(Value, usize),
    Var(String, usize),
    List(Vec<Expr>, usize),
    Dict(Vec<(String, Expr)>, usize),
    Unary(String, Box<Expr>, usize),
    Binary(String, Box<Expr>, Box<Expr>, usize),
    Index(Box<Expr>, Box<Expr>, usize),
    Member(Box<Expr>, String, usize),
    Call(Box<Expr>, Vec<ArgSpec>, usize),
}

impl Expr {
    fn line(&self) -> usize {
        match self {
            Expr::Lit(_, l)
            | Expr::Var(_, l)
            | Expr::List(_, l)
            | Expr::Dict(_, l)
            | Expr::Unary(_, _, l)
            | Expr::Binary(_, _, _, l)
            | Expr::Index(_, _, l)
            | Expr::Member(_, _, l)
            | Expr::Call(_, _, l) => *l,
        }
    }
}

#[derive(Debug, Clone)]
enum Stmt {
    Pass,
    Break,
    Continue,
    Return(Option<Expr>),
    Expr(Expr, usize),
    Assign(Expr, Expr, usize),
    CompoundAssign(Expr, String, Expr, usize),
    If(Vec<(Option<Expr>, Vec<Stmt>)>, usize),
    While(Expr, Vec<Stmt>, usize),
    For(String, Expr, Vec<Stmt>, usize),
    Def(String, Vec<String>, Vec<Stmt>),
}

struct Parser {
    toks: Vec<Tok>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> &Tok {
        self.toks.get(self.pos).unwrap_or_else(|| self.toks.last().unwrap())
    }
    fn peek2(&self) -> &Tok {
        self.toks.get(self.pos + 1).unwrap_or_else(|| self.toks.last().unwrap())
    }
    fn advance(&mut self) -> Tok {
        let t = self.peek().clone();
        if self.pos + 1 < self.toks.len() {
            self.pos += 1;
        }
        t
    }
    fn skip_nl(&mut self) {
        while matches!(self.peek().kind, TokKind::Newline) {
            self.advance();
        }
    }
    fn parse_program(&mut self) -> Result<Vec<Stmt>, String> {
        let mut out = Vec::new();
        self.skip_nl();
        while !matches!(self.peek().kind, TokKind::Eof) {
            out.push(self.parse_stmt()?);
            self.skip_nl();
        }
        Ok(out)
    }

    fn parse_suite(&mut self) -> Result<Vec<Stmt>, String> {
        if matches!(self.peek().kind, TokKind::Colon) {
            self.advance();
            if matches!(self.peek().kind, TokKind::Newline) {
                self.advance();
                if !matches!(self.peek().kind, TokKind::Indent) {
                    return Err(format!("Expected indented block at line {}", self.peek().line));
                }
                self.advance();
                let mut body = Vec::new();
                while !matches!(self.peek().kind, TokKind::Dedent | TokKind::Eof) {
                    self.skip_nl();
                    if matches!(self.peek().kind, TokKind::Dedent | TokKind::Eof) {
                        break;
                    }
                    body.push(self.parse_stmt()?);
                    self.skip_nl();
                }
                if !matches!(self.peek().kind, TokKind::Dedent) {
                    return Err(format!("Expected dedent at line {}", self.peek().line));
                }
                self.advance();
                return Ok(body);
            }
            return Ok(vec![self.parse_simple_stmt()?]);
        }
        if matches!(self.peek().kind, TokKind::LBrace) {
            self.advance();
            self.skip_nl();
            let mut body = Vec::new();
            while !matches!(self.peek().kind, TokKind::RBrace | TokKind::Eof) {
                body.push(self.parse_stmt()?);
                self.skip_nl();
            }
            if !matches!(self.peek().kind, TokKind::RBrace) {
                return Err(format!("Expected '}}' at line {}", self.peek().line));
            }
            self.advance();
            return Ok(body);
        }
        Err(format!("SyntaxError at line {}: expected ':' or '{{'", self.peek().line))
    }

    fn parse_stmt(&mut self) -> Result<Stmt, String> {
        match self.peek().kind {
            TokKind::If => self.parse_if(),
            TokKind::While => {
                let l = self.advance().line;
                let cond = self.parse_expr()?;
                let body = self.parse_suite()?;
                Ok(Stmt::While(cond, body, l))
            }
            TokKind::For => {
                let l = self.advance().line;
                let var = match self.advance().kind {
                    TokKind::Ident(s) => s,
                    _ => return Err(format!("Expected loop variable at line {l}")),
                };
                if !matches!(self.peek().kind, TokKind::In) {
                    return Err(format!("Expected 'in' at line {}", self.peek().line));
                }
                self.advance();
                let seq = self.parse_expr()?;
                let body = self.parse_suite()?;
                Ok(Stmt::For(var, seq, body, l))
            }
            TokKind::Def => {
                let l = self.advance().line;
                let name = match self.advance().kind {
                    TokKind::Ident(s) => s,
                    _ => return Err(format!("Expected function name at line {l}")),
                };
                if !matches!(self.peek().kind, TokKind::LParen) {
                    return Err(format!("Expected '(' at line {l}"));
                }
                self.advance();
                let mut params = Vec::new();
                if !matches!(self.peek().kind, TokKind::RParen) {
                    loop {
                        match self.advance().kind {
                            TokKind::Ident(p) => params.push(p),
                            _ => return Err(format!("Expected param name at line {l}")),
                        }
                        if matches!(self.peek().kind, TokKind::Comma) {
                            self.advance();
                        } else {
                            break;
                        }
                    }
                }
                if !matches!(self.peek().kind, TokKind::RParen) {
                    return Err(format!("Expected ')' at line {l}"));
                }
                self.advance();
                let body = self.parse_suite()?;
                Ok(Stmt::Def(name, params, body))
            }
            _ => self.parse_simple_stmt(),
        }
    }

    fn parse_if(&mut self) -> Result<Stmt, String> {
        let l = self.advance().line;
        let mut branches = Vec::new();
        let cond = self.parse_expr()?;
        let body = self.parse_suite()?;
        branches.push((Some(cond), body));
        self.skip_nl();
        while matches!(self.peek().kind, TokKind::Elif) {
            self.advance();
            let c = self.parse_expr()?;
            let b = self.parse_suite()?;
            branches.push((Some(c), b));
            self.skip_nl();
        }
        if matches!(self.peek().kind, TokKind::Else) {
            self.advance();
            if matches!(self.peek().kind, TokKind::If) {
                self.advance();
                let c = self.parse_expr()?;
                let b = self.parse_suite()?;
                branches.push((Some(c), b));
            } else {
                branches.push((None, self.parse_suite()?));
            }
        }
        Ok(Stmt::If(branches, l))
    }

    fn parse_simple_stmt(&mut self) -> Result<Stmt, String> {
        let l = self.peek().line;
        if matches!(self.peek().kind, TokKind::Pass) {
            self.advance();
            let _ = self.eat_stmt_end();
            return Ok(Stmt::Pass);
        }
        if matches!(self.peek().kind, TokKind::Break) {
            self.advance();
            let _ = self.eat_stmt_end();
            return Ok(Stmt::Break);
        }
        if matches!(self.peek().kind, TokKind::Continue) {
            self.advance();
            let _ = self.eat_stmt_end();
            return Ok(Stmt::Continue);
        }
        if matches!(self.peek().kind, TokKind::Return) {
            self.advance();
            let val = if matches!(
                self.peek().kind,
                TokKind::Newline | TokKind::Eof | TokKind::Dedent | TokKind::RBrace
            ) {
                None
            } else {
                Some(self.parse_expr()?)
            };
            let _ = self.eat_stmt_end();
            return Ok(Stmt::Return(val));
        }
        if matches!(self.peek().kind, TokKind::Let) {
            self.advance();
        }
        let lhs = self.parse_expr()?;
        let stmt = match self.peek().kind {
            TokKind::Assign => {
                self.advance();
                Stmt::Assign(lhs, self.parse_expr()?, l)
            }
            TokKind::PlusAssign => { self.advance(); Stmt::CompoundAssign(lhs, "+".into(), self.parse_expr()?, l) }
            TokKind::MinusAssign => { self.advance(); Stmt::CompoundAssign(lhs, "-".into(), self.parse_expr()?, l) }
            TokKind::StarAssign => { self.advance(); Stmt::CompoundAssign(lhs, "*".into(), self.parse_expr()?, l) }
            TokKind::SlashAssign => { self.advance(); Stmt::CompoundAssign(lhs, "/".into(), self.parse_expr()?, l) }
            _ => Stmt::Expr(lhs, l),
        };
        let _ = self.eat_stmt_end();
        Ok(stmt)
    }

    fn eat_stmt_end(&mut self) {
        if matches!(self.peek().kind, TokKind::Newline) {
            self.advance();
        }
    }

    fn parse_expr(&mut self) -> Result<Expr, String> {
        self.parse_or()
    }
    fn parse_or(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_and()?;
        while matches!(self.peek().kind, TokKind::Or) {
            let l = self.advance().line;
            left = Expr::Binary("or".into(), Box::new(left), Box::new(self.parse_and()?), l);
        }
        Ok(left)
    }
    fn parse_and(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_not()?;
        while matches!(self.peek().kind, TokKind::And) {
            let l = self.advance().line;
            left = Expr::Binary("and".into(), Box::new(left), Box::new(self.parse_not()?), l);
        }
        Ok(left)
    }
    fn parse_not(&mut self) -> Result<Expr, String> {
        if matches!(self.peek().kind, TokKind::Not) {
            let l = self.advance().line;
            return Ok(Expr::Unary("not".into(), Box::new(self.parse_not()?), l));
        }
        self.parse_cmp()
    }
    fn parse_cmp(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_add()?;
        loop {
            let op = match self.peek().kind {
                TokKind::Eq => "==",
                TokKind::Ne => "!=",
                TokKind::Lt => "<",
                TokKind::Le => "<=",
                TokKind::Gt => ">",
                TokKind::Ge => ">=",
                TokKind::In => "in",
                TokKind::Not if matches!(self.peek2().kind, TokKind::In) => {
                    let l = self.advance().line;
                    self.advance();
                    left = Expr::Binary("not in".into(), Box::new(left), Box::new(self.parse_add()?), l);
                    continue;
                }
                _ => break,
            };
            let l = self.advance().line;
            left = Expr::Binary(op.into(), Box::new(left), Box::new(self.parse_add()?), l);
        }
        Ok(left)
    }
    fn parse_add(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_mul()?;
        while matches!(self.peek().kind, TokKind::Plus | TokKind::Minus) {
            let t = self.advance();
            let op = if matches!(t.kind, TokKind::Plus) { "+" } else { "-" };
            left = Expr::Binary(op.into(), Box::new(left), Box::new(self.parse_mul()?), t.line);
        }
        Ok(left)
    }
    fn parse_mul(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek().kind {
                TokKind::Star => "*",
                TokKind::Slash => "/",
                TokKind::SlashSlash => "//",
                TokKind::Percent => "%",
                _ => break,
            };
            let l = self.advance().line;
            left = Expr::Binary(op.into(), Box::new(left), Box::new(self.parse_unary()?), l);
        }
        Ok(left)
    }
    fn parse_unary(&mut self) -> Result<Expr, String> {
        if matches!(self.peek().kind, TokKind::Minus | TokKind::Plus) {
            let t = self.advance();
            let op = if matches!(t.kind, TokKind::Minus) { "-" } else { "+" };
            return Ok(Expr::Unary(op.into(), Box::new(self.parse_unary()?), t.line));
        }
        self.parse_pow()
    }
    fn parse_pow(&mut self) -> Result<Expr, String> {
        let left = self.parse_postfix()?;
        if matches!(self.peek().kind, TokKind::StarStar) {
            let l = self.advance().line;
            return Ok(Expr::Binary("**".into(), Box::new(left), Box::new(self.parse_unary()?), l));
        }
        Ok(left)
    }
    fn parse_postfix(&mut self) -> Result<Expr, String> {
        let mut cur = self.parse_primary()?;
        loop {
            match self.peek().kind {
                TokKind::LParen => {
                    let l = self.advance().line;
                    let mut args = Vec::new();
                    if !matches!(self.peek().kind, TokKind::RParen) {
                        loop {
                            if matches!(self.peek().kind, TokKind::Comma | TokKind::RParen) {
                                break;
                            }
                            if matches!(self.peek().kind, TokKind::Ident(_)) && matches!(self.peek2().kind, TokKind::Assign) {
                                let kw = match self.advance().kind {
                                    TokKind::Ident(s) => s,
                                    _ => unreachable!(),
                                };
                                self.advance();
                                args.push(ArgSpec { kw: Some(kw), expr: self.parse_expr()? });
                            } else {
                                args.push(ArgSpec { kw: None, expr: self.parse_expr()? });
                            }
                            if matches!(self.peek().kind, TokKind::Comma) {
                                self.advance();
                            } else {
                                break;
                            }
                        }
                    }
                    if !matches!(self.peek().kind, TokKind::RParen) {
                        return Err(format!("Expected ')' at line {l}"));
                    }
                    self.advance();
                    cur = Expr::Call(Box::new(cur), args, l);
                }
                TokKind::LBracket => {
                    let l = self.advance().line;
                    let idx = self.parse_expr()?;
                    if !matches!(self.peek().kind, TokKind::RBracket) {
                        return Err(format!("Expected ']' at line {l}"));
                    }
                    self.advance();
                    cur = Expr::Index(Box::new(cur), Box::new(idx), l);
                }
                TokKind::Dot => {
                    let l = self.advance().line;
                    let name = match self.advance().kind {
                        TokKind::Ident(s) => s,
                        _ => return Err(format!("Expected member name after '.' at line {l}")),
                    };
                    cur = Expr::Member(Box::new(cur), name, l);
                }
                _ => break,
            }
        }
        Ok(cur)
    }
    fn parse_primary(&mut self) -> Result<Expr, String> {
        let t = self.peek().clone();
        match t.kind {
            TokKind::Num(n) => {
                self.advance();
                let val = if n.fract() == 0.0 && n >= (i64::MIN as f64) && n <= (i64::MAX as f64) {
                    json!(n as i64)
                } else {
                    json!(n)
                };
                Ok(Expr::Lit(val, t.line))
            }
            TokKind::Str(s) => { self.advance(); Ok(Expr::Lit(Value::String(s), t.line)) }
            TokKind::Bool(b) => { self.advance(); Ok(Expr::Lit(Value::Bool(b), t.line)) }
            TokKind::Null => { self.advance(); Ok(Expr::Lit(Value::Null, t.line)) }
            TokKind::Ident(s) => { self.advance(); Ok(Expr::Var(s, t.line)) }
            TokKind::LParen => {
                self.advance();
                let inner = self.parse_expr()?;
                if !matches!(self.peek().kind, TokKind::RParen) {
                    return Err(format!("Expected ')' at line {}", t.line));
                }
                self.advance();
                Ok(inner)
            }
            TokKind::LBracket => {
                self.advance();
                let mut items = Vec::new();
                if !matches!(self.peek().kind, TokKind::RBracket) {
                    loop {
                        if matches!(self.peek().kind, TokKind::RBracket) {
                            break;
                        }
                        items.push(self.parse_expr()?);
                        if matches!(self.peek().kind, TokKind::Comma) {
                            self.advance();
                        } else {
                            break;
                        }
                    }
                }
                if !matches!(self.peek().kind, TokKind::RBracket) {
                    return Err(format!("Expected ']' at line {}", t.line));
                }
                self.advance();
                Ok(Expr::List(items, t.line))
            }
            TokKind::LBrace => {
                self.advance();
                let mut entries = Vec::new();
                if !matches!(self.peek().kind, TokKind::RBrace) {
                    loop {
                        if matches!(self.peek().kind, TokKind::RBrace) {
                            break;
                        }
                        let key = match self.advance().kind {
                            TokKind::Str(s) | TokKind::Ident(s) => s,
                            _ => return Err(format!("Expected dict key at line {}", t.line)),
                        };
                        if !matches!(self.peek().kind, TokKind::Colon) {
                            return Err(format!("Expected ':' in dict at line {}", t.line));
                        }
                        self.advance();
                        entries.push((key, self.parse_expr()?));
                        if matches!(self.peek().kind, TokKind::Comma) {
                            self.advance();
                        } else {
                            break;
                        }
                    }
                }
                if !matches!(self.peek().kind, TokKind::RBrace) {
                    return Err(format!("Expected '}}' at line {}", t.line));
                }
                self.advance();
                Ok(Expr::Dict(entries, t.line))
            }
            _ => Err(format!("SyntaxError at line {}: unexpected token", t.line)),
        }
    }
}

enum Control {
    Next,
    Return(Value),
    Break,
    Continue,
    Final(Value),
    Err(String),
}

fn to_display(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        other => other.to_string(),
    }
}

fn is_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn num_val(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_i64().map(|x| x as f64))
}

fn num_to_json(n: f64) -> Value {
    if n.fract() == 0.0 && n >= (i64::MIN as f64) && n <= (i64::MAX as f64) {
        json!(n as i64)
    } else {
        json!(n)
    }
}

#[derive(Debug, Clone)]
pub struct EdgeVmSession {
    globals: HashMap<String, Value>,
    functions: HashMap<String, (Vec<String>, Vec<Stmt>)>,
    max_ops: usize,
}

impl Default for EdgeVmSession {
    fn default() -> Self {
        Self {
            globals: HashMap::new(),
            functions: HashMap::new(),
            max_ops: 50_000,
        }
    }
}

struct ExecCtx<'h> {
    globals: HashMap<String, Value>,
    functions: HashMap<String, (Vec<String>, Vec<Stmt>)>,
    stdout: String,
    ops: usize,
    depth: usize,
    max_ops: usize,
    host: &'h dyn EdgeHostBridge,
}

impl<'h> ExecCtx<'h> {
    fn tick(&mut self, line: usize) -> Result<(), String> {
        self.ops += 1;
        if self.ops > self.max_ops {
            return Err(format!("ExecutionLimitExceeded (line {line}): max steps reached"));
        }
        Ok(())
    }
}

impl EdgeVmSession {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn execute(&mut self, code: &str, host: &dyn EdgeHostBridge) -> EdgeCodeOutcome {
        let toks = match tokenize(code) {
            Ok(t) => t,
            Err(e) => {
                return EdgeCodeOutcome {
                    ok: false,
                    stdout: String::new(),
                    has_final: false,
                    result_json: None,
                    error: Some(e),
                };
            }
        };
        let stmts = match (Parser { toks, pos: 0 }).parse_program() {
            Ok(s) => s,
            Err(e) => {
                return EdgeCodeOutcome {
                    ok: false,
                    stdout: String::new(),
                    has_final: false,
                    result_json: None,
                    error: Some(e),
                };
            }
        };

        let mut ctx = ExecCtx {
            globals: std::mem::take(&mut self.globals),
            functions: std::mem::take(&mut self.functions),
            stdout: String::new(),
            ops: 0,
            depth: 0,
            max_ops: self.max_ops,
            host,
        };
        let mut locals = HashMap::new();
        let ctrl = run_stmts(&stmts, &mut locals, &mut ctx, true).await;
        let stdout = std::mem::take(&mut ctx.stdout);
        self.globals = ctx.globals;
        self.functions = ctx.functions;
        match ctrl {
            Control::Final(v) => EdgeCodeOutcome {
                ok: true,
                stdout,
                has_final: true,
                result_json: Some(v),
                error: None,
            },
            Control::Err(e) => EdgeCodeOutcome {
                ok: false,
                stdout,
                has_final: false,
                result_json: None,
                error: Some(e),
            },
            Control::Next | Control::Return(_) | Control::Break | Control::Continue => EdgeCodeOutcome {
                ok: true,
                stdout,
                has_final: false,
                result_json: None,
                error: None,
            },
        }
    }
}

fn lookup_var(name: &str, locals: &HashMap<String, Value>, ctx: &ExecCtx<'_>, use_globals_only: bool) -> Option<Value> {
    if !use_globals_only {
        if let Some(v) = locals.get(name) {
            return Some(v.clone());
        }
    }
    ctx.globals.get(name).cloned()
}

fn assign_var(name: &str, val: Value, locals: &mut HashMap<String, Value>, ctx: &mut ExecCtx<'_>, use_globals_only: bool) {
    if use_globals_only {
        ctx.globals.insert(name.to_string(), val);
    } else {
        locals.insert(name.to_string(), val);
    }
}

fn run_stmts<'f, 'h: 'f>(
    stmts: &'f [Stmt],
    locals: &'f mut HashMap<String, Value>,
    ctx: &'f mut ExecCtx<'h>,
    is_global: bool,
) -> Pin<Box<dyn Future<Output = Control> + 'f>> {
    Box::pin(async move {
        for st in stmts {
            match st {
                Stmt::Pass => {}
                Stmt::Break => return Control::Break,
                Stmt::Continue => return Control::Continue,
                Stmt::Return(expr) => {
                    let v = match expr {
                        Some(e) => match eval_expr(e, locals, ctx, is_global).await {
                            Ok(val) => val,
                            Err(c) => return c,
                        },
                        None => Value::Null,
                    };
                    return Control::Return(v);
                }
                Stmt::Def(name, params, body) => {
                    ctx.functions.insert(name.clone(), (params.clone(), body.clone()));
                }
                Stmt::Expr(e, l) => {
                    if let Err(err) = ctx.tick(*l) {
                        return Control::Err(err);
                    }
                    if let Err(c) = eval_expr(e, locals, ctx, is_global).await {
                        return c;
                    }
                }
                Stmt::Assign(target, expr, l) => {
                    if let Err(err) = ctx.tick(*l) {
                        return Control::Err(err);
                    }
                    let val = match eval_expr(expr, locals, ctx, is_global).await {
                        Ok(v) => v,
                        Err(c) => return c,
                    };
                    if let Err(e) = assign_target(target, val, locals, ctx, is_global).await {
                        return e;
                    }
                }
                Stmt::CompoundAssign(target, op, expr, l) => {
                    if let Err(err) = ctx.tick(*l) {
                        return Control::Err(err);
                    }
                    let cur = match eval_expr(target, locals, ctx, is_global).await {
                        Ok(v) => v,
                        Err(c) => return c,
                    };
                    let rhs = match eval_expr(expr, locals, ctx, is_global).await {
                        Ok(v) => v,
                        Err(c) => return c,
                    };
                    let next = match apply_bin(op, &cur, &rhs, *l) {
                        Ok(v) => v,
                        Err(e) => return Control::Err(e),
                    };
                    if let Err(e) = assign_target(target, next, locals, ctx, is_global).await {
                        return e;
                    }
                }
                Stmt::If(branches, l) => {
                    if let Err(err) = ctx.tick(*l) {
                        return Control::Err(err);
                    }
                    for (cond, body) in branches {
                        let take = match cond {
                            Some(c) => match eval_expr(c, locals, ctx, is_global).await {
                                Ok(v) => is_truthy(&v),
                                Err(err) => return err,
                            },
                            None => true,
                        };
                        if take {
                            match run_stmts(body, locals, ctx, is_global).await {
                                Control::Next => {}
                                other => return other,
                            }
                            break;
                        }
                    }
                }
                Stmt::While(cond, body, l) => {
                    loop {
                        if let Err(err) = ctx.tick(*l) {
                            return Control::Err(err);
                        }
                        let ok = match eval_expr(cond, locals, ctx, is_global).await {
                            Ok(v) => is_truthy(&v),
                            Err(c) => return c,
                        };
                        if !ok {
                            break;
                        }
                        match run_stmts(body, locals, ctx, is_global).await {
                            Control::Next | Control::Continue => {}
                            Control::Break => break,
                            other => return other,
                        }
                    }
                }
                Stmt::For(var, seq_expr, body, l) => {
                    let seq = match eval_expr(seq_expr, locals, ctx, is_global).await {
                        Ok(v) => v,
                        Err(c) => return c,
                    };
                    let items: Vec<Value> = match seq {
                        Value::Array(a) => a,
                        Value::Object(m) => m.keys().cloned().map(Value::String).collect(),
                        Value::String(s) => s.chars().map(|c| Value::String(c.to_string())).collect(),
                        _ => return Control::Err(format!("TypeError (line {l}): object not iterable")),
                    };
                    for item in items {
                        if let Err(err) = ctx.tick(*l) {
                            return Control::Err(err);
                        }
                        assign_var(var, item, locals, ctx, is_global);
                        match run_stmts(body, locals, ctx, is_global).await {
                            Control::Next | Control::Continue => {}
                            Control::Break => break,
                            other => return other,
                        }
                    }
                }
            }
        }
        Control::Next
    })
}

async fn assign_target<'h>(
    target: &Expr,
    val: Value,
    locals: &mut HashMap<String, Value>,
    ctx: &mut ExecCtx<'h>,
    is_global: bool,
) -> Result<(), Control> {
    match target {
        Expr::Var(name, _) => {
            assign_var(name, val, locals, ctx, is_global);
            Ok(())
        }
        Expr::Index(base_expr, key_expr, l) => {
            let key = eval_expr(key_expr, locals, ctx, is_global).await?;
            let Expr::Var(vname, _) = base_expr.as_ref() else {
                return Err(Control::Err(format!("TypeError (line {l}): nested assignment unsupported")));
            };
            let mut cur = lookup_var(vname, locals, ctx, is_global)
                .ok_or_else(|| Control::Err(format!("NameError (line {l}): '{vname}' not defined")))?;
            match &mut cur {
                Value::Object(m) => {
                    m.insert(to_display(&key), val);
                }
                Value::Array(a) => {
                    let mut idx = key.as_i64().unwrap_or(0);
                    if idx < 0 {
                        idx += a.len() as i64;
                    }
                    if idx < 0 || (idx as usize) >= a.len() {
                        return Err(Control::Err(format!("IndexError (line {l}): out of range")));
                    }
                    a[idx as usize] = val;
                }
                _ => return Err(Control::Err(format!("TypeError (line {l}): not subscriptable"))),
            }
            assign_var(vname, cur, locals, ctx, is_global);
            Ok(())
        }
        Expr::Member(base_expr, field, l) => {
            let Expr::Var(vname, _) = base_expr.as_ref() else {
                return Err(Control::Err(format!("TypeError (line {l}): invalid attribute target")));
            };
            let mut cur = lookup_var(vname, locals, ctx, is_global)
                .ok_or_else(|| Control::Err(format!("NameError (line {l}): '{vname}' not defined")))?;
            let Value::Object(ref mut m) = cur else {
                return Err(Control::Err(format!("AttributeError (line {l}): expected object")));
            };
            m.insert(field.clone(), val);
            assign_var(vname, cur, locals, ctx, is_global);
            Ok(())
        }
        other => Err(Control::Err(format!("SyntaxError (line {}): invalid assign target", other.line()))),
    }
}

fn eval_expr<'f, 'h: 'f>(
    expr: &'f Expr,
    locals: &'f mut HashMap<String, Value>,
    ctx: &'f mut ExecCtx<'h>,
    is_global: bool,
) -> Pin<Box<dyn Future<Output = Result<Value, Control>> + 'f>> {
    Box::pin(async move {
        ctx.tick(expr.line()).map_err(Control::Err)?;
        match expr {
            Expr::Lit(v, _) => Ok(v.clone()),
            Expr::Var(name, l) => {
                if let Some(v) = lookup_var(name, locals, ctx, is_global) {
                    return Ok(v);
                }
                if name == "self" || name == "agent" || name == "tools" {
                    return Ok(json!({"__liate_proxy__": true}));
                }
                Err(Control::Err(format!("NameError (line {l}): '{name}' is not defined")))
            }
            Expr::List(items, _) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    out.push(eval_expr(item, locals, ctx, is_global).await?);
                }
                Ok(Value::Array(out))
            }
            Expr::Dict(entries, _) => {
                let mut map = Map::new();
                for (k, v) in entries {
                    map.insert(k.clone(), eval_expr(v, locals, ctx, is_global).await?);
                }
                Ok(Value::Object(map))
            }
            Expr::Unary(op, inner, _) => {
                let v = eval_expr(inner, locals, ctx, is_global).await?;
                match op.as_str() {
                    "not" => Ok(Value::Bool(!is_truthy(&v))),
                    "-" => Ok(num_to_json(-num_val(&v).unwrap_or(0.0))),
                    _ => Ok(v),
                }
            }
            Expr::Binary(op, a, b, l) => {
                if op == "and" {
                    let av = eval_expr(a, locals, ctx, is_global).await?;
                    return if is_truthy(&av) {
                        eval_expr(b, locals, ctx, is_global).await
                    } else {
                        Ok(av)
                    };
                }
                if op == "or" {
                    let av = eval_expr(a, locals, ctx, is_global).await?;
                    return if is_truthy(&av) {
                        Ok(av)
                    } else {
                        eval_expr(b, locals, ctx, is_global).await
                    };
                }
                let av = eval_expr(a, locals, ctx, is_global).await?;
                let bv = eval_expr(b, locals, ctx, is_global).await?;
                apply_bin(op, &av, &bv, *l).map_err(Control::Err)
            }
            Expr::Index(base_e, key_e, l) => {
                let base = eval_expr(base_e, locals, ctx, is_global).await?;
                let key = eval_expr(key_e, locals, ctx, is_global).await?;
                match base {
                    Value::Object(m) => {
                        let k = to_display(&key);
                        m.get(&k).cloned().ok_or_else(|| Control::Err(format!("KeyError (line {l}): '{k}'")))
                    }
                    Value::Array(a) => {
                        let mut idx = key.as_i64().ok_or_else(|| Control::Err(format!("TypeError (line {l})")))?;
                        if idx < 0 {
                            idx += a.len() as i64;
                        }
                        a.get(idx as usize)
                            .cloned()
                            .ok_or_else(|| Control::Err(format!("IndexError (line {l}): out of range")))
                    }
                    Value::String(s) => {
                        let chars: Vec<char> = s.chars().collect();
                        let mut idx = key.as_i64().ok_or_else(|| Control::Err(format!("TypeError (line {l})")))?;
                        if idx < 0 {
                            idx += chars.len() as i64;
                        }
                        chars
                            .get(idx as usize)
                            .map(|c| Value::String(c.to_string()))
                            .ok_or_else(|| Control::Err(format!("IndexError (line {l}): out of range")))
                    }
                    _ => Err(Control::Err(format!("TypeError (line {l}): not subscriptable"))),
                }
            }
            Expr::Member(base_e, field, l) => {
                let base = eval_expr(base_e, locals, ctx, is_global).await?;
                match base {
                    Value::Object(m) => m
                        .get(field)
                        .cloned()
                        .or_else(|| (field == "length").then(|| json!(m.len())))
                        .ok_or_else(|| Control::Err(format!("AttributeError (line {l}): '{field}'"))),
                    Value::Array(a) if field == "length" => Ok(json!(a.len())),
                    Value::String(s) if field == "length" => Ok(json!(s.len())),
                    _ => Err(Control::Err(format!("AttributeError (line {l}): '{field}'"))),
                }
            }
            Expr::Call(callee, args_spec, l) => {
                let mut pos_args = Vec::new();
                let mut kw_args = Map::new();
                for arg in args_spec {
                    let v = eval_expr(&arg.expr, locals, ctx, is_global).await?;
                    if let Some(k) = &arg.kw {
                        kw_args.insert(k.clone(), v);
                    } else {
                        pos_args.push(v);
                    }
                }

                if let Expr::Member(obj_e, method, _) = callee.as_ref() {
                    if let Expr::Var(vname, _) = obj_e.as_ref() {
                        if vname == "self" || vname == "agent" || vname == "tools" {
                            if method == "doc" {
                                let target = pos_args.first().map(to_display).unwrap_or_default();
                                return Ok(Value::String(ctx.host.doc_lookup(&target)));
                            }
                            if method == "call_tool" {
                                let Some(tname) = pos_args.first().map(to_display) else {
                                    return Err(Control::Err("call_tool(name, args) requires name".into()));
                                };
                                let targs = pos_args.get(1).cloned().unwrap_or(Value::Object(kw_args));
                                let raw = ctx.host.call_tool(tname, targs).await.map_err(Control::Err)?;
                                return Ok(serde_json::from_str::<Value>(&raw).unwrap_or(Value::String(raw)));
                            }
                            let targs = pos_args
                                .first()
                                .filter(|v| v.is_object())
                                .cloned()
                                .unwrap_or(Value::Object(kw_args));
                            let raw = ctx.host.call_tool(method.clone(), targs).await.map_err(Control::Err)?;
                            return Ok(serde_json::from_str::<Value>(&raw).unwrap_or(Value::String(raw)));
                        }
                        if method == "append" {
                            if let Some(Value::Array(mut arr)) = lookup_var(vname, locals, ctx, is_global) {
                                if let Some(item) = pos_args.first() {
                                    arr.push(item.clone());
                                    assign_var(vname, Value::Array(arr), locals, ctx, is_global);
                                    return Ok(Value::Null);
                                }
                            }
                        }
                    }
                    let target = eval_expr(obj_e, locals, ctx, is_global).await?;
                    return match (target, method.as_str()) {
                        (Value::String(s), "lower") => Ok(Value::String(s.to_lowercase())),
                        (Value::String(s), "upper") => Ok(Value::String(s.to_uppercase())),
                        (Value::String(s), "strip" | "trim") => Ok(Value::String(s.trim().to_string())),
                        (Value::Object(m), "get") => {
                            let k = pos_args.first().map(to_display).unwrap_or_default();
                            Ok(m.get(&k).cloned().unwrap_or_else(|| pos_args.get(1).cloned().unwrap_or(Value::Null)))
                        }
                        (Value::Object(m), "keys") => Ok(Value::Array(m.keys().cloned().map(Value::String).collect())),
                        _ => Err(Control::Err(format!("AttributeError (line {l}): unsupported method '{method}'"))),
                    };
                }

                let Expr::Var(fn_name, _) = callee.as_ref() else {
                    return Err(Control::Err(format!("TypeError (line {l}): not callable")));
                };

                match fn_name.as_str() {
                    "return_result" => {
                        let ret = pos_args
                            .into_iter()
                            .next()
                            .unwrap_or_else(|| if kw_args.is_empty() { Value::Null } else { Value::Object(kw_args) });
                        Err(Control::Final(ret))
                    }
                    "doc" => {
                        let target = pos_args.first().map(to_display).unwrap_or_default();
                        Ok(Value::String(ctx.host.doc_lookup(&target)))
                    }
                    "print" => {
                        let rendered: Vec<String> = pos_args.iter().map(to_display).collect();
                        ctx.stdout.push_str(&rendered.join(" "));
                        ctx.stdout.push('\n');
                        Ok(Value::Null)
                    }
                    "len" => match pos_args.first() {
                        Some(Value::Array(a)) => Ok(json!(a.len())),
                        Some(Value::Object(o)) => Ok(json!(o.len())),
                        Some(Value::String(s)) => Ok(json!(s.len())),
                        _ => Err(Control::Err("TypeError: object has no len()".into())),
                    },
                    "str" => Ok(Value::String(pos_args.first().map(to_display).unwrap_or_default())),
                    "int" => match pos_args.first() {
                        Some(v) if num_val(v).is_some() => Ok(json!(num_val(v).unwrap() as i64)),
                        Some(Value::Bool(b)) => Ok(json!(if *b { 1 } else { 0 })),
                        Some(Value::String(s)) => Ok(json!(s.trim().parse::<i64>().unwrap_or(0))),
                        _ => Ok(json!(0)),
                    },
                    "float" => Ok(json!(pos_args.first().and_then(num_val).unwrap_or(0.0))),
                    "bool" => Ok(Value::Bool(pos_args.first().is_some_and(is_truthy))),
                    "abs" => Ok(num_to_json(pos_args.first().and_then(num_val).unwrap_or(0.0).abs())),
                    "sum" => {
                        let total = match pos_args.first() {
                            Some(Value::Array(a)) => a.iter().filter_map(num_val).sum(),
                            _ => 0.0,
                        };
                        Ok(num_to_json(total))
                    }
                    "range" => {
                        let (start, stop, step) = match pos_args.len() {
                            0 => (0, 0, 1),
                            1 => (0, pos_args[0].as_i64().unwrap_or(0), 1),
                            2 => (pos_args[0].as_i64().unwrap_or(0), pos_args[1].as_i64().unwrap_or(0), 1),
                            _ => (
                                pos_args[0].as_i64().unwrap_or(0),
                                pos_args[1].as_i64().unwrap_or(0),
                                pos_args[2].as_i64().unwrap_or(1),
                            ),
                        };
                        if step == 0 {
                            return Err(Control::Err("ValueError: range step cannot be zero".into()));
                        }
                        let mut out = Vec::new();
                        let mut cur = start;
                        while (if step > 0 { cur < stop } else { cur > stop }) && out.len() < 10_000 {
                            out.push(json!(cur));
                            cur += step;
                        }
                        Ok(Value::Array(out))
                    }
                    "json_parse" => {
                        let raw = pos_args.first().and_then(|v| v.as_str()).unwrap_or("");
                        serde_json::from_str::<Value>(raw).map_err(|e| Control::Err(e.to_string()))
                    }
                    "json_stringify" => Ok(Value::String(
                        pos_args.first().map(Value::to_string).unwrap_or_else(|| "null".into()),
                    )),
                    other => {
                        let Some((params, body)) = ctx.functions.get(other).cloned() else {
                            return Err(Control::Err(format!("NameError (line {l}): function '{other}' is not defined")));
                        };
                        if ctx.depth >= 32 {
                            return Err(Control::Err("RecursionError: maximum call depth reached".into()));
                        }
                        ctx.depth += 1;
                        let mut fn_locals = HashMap::new();
                        for (idx, p) in params.iter().enumerate() {
                            let val = pos_args
                                .get(idx)
                                .cloned()
                                .or_else(|| kw_args.get(p).cloned())
                                .unwrap_or(Value::Null);
                            fn_locals.insert(p.clone(), val);
                        }
                        let ctrl = run_stmts(&body, &mut fn_locals, ctx, false).await;
                        ctx.depth -= 1;
                        match ctrl {
                            Control::Next => Ok(Value::Null),
                            Control::Return(v) => Ok(v),
                            Control::Final(v) => Err(Control::Final(v)),
                            Control::Err(e) => Err(Control::Err(e)),
                            Control::Break | Control::Continue => Ok(Value::Null),
                        }
                    }
                }
            }
        }
    })
}

fn apply_bin(op: &str, a: &Value, b: &Value, line: usize) -> Result<Value, String> {
    match op {
        "==" => Ok(Value::Bool(a == b)),
        "!=" => Ok(Value::Bool(a != b)),
        "in" | "not in" => {
            let found = match b {
                Value::String(s) => a.as_str().is_some_and(|sub| s.contains(sub)),
                Value::Object(m) => m.contains_key(&to_display(a)),
                Value::Array(arr) => arr.iter().any(|x| x == a),
                _ => return Err(format!("TypeError (line {line}): not iterable for 'in'")),
            };
            Ok(Value::Bool(if op == "in" { found } else { !found }))
        }
        "+" => {
            if let (Some(sa), Some(sb)) = (a.as_str(), b.as_str()) {
                return Ok(Value::String(format!("{sa}{sb}")));
            }
            if let (Some(aa), Some(ab)) = (a.as_array(), b.as_array()) {
                let mut out = aa.clone();
                out.extend(ab.clone());
                return Ok(Value::Array(out));
            }
            match (num_val(a), num_val(b)) {
                (Some(x), Some(y)) => Ok(num_to_json(x + y)),
                _ => Err(format!("TypeError (line {line}): invalid '+' operands")),
            }
        }
        "*" => {
            if let (Some(s), Some(n)) = (a.as_str(), num_val(b)) {
                return Ok(Value::String(s.repeat((n as usize).min(1000))));
            }
            match (num_val(a), num_val(b)) {
                (Some(x), Some(y)) => Ok(num_to_json(x * y)),
                _ => Err(format!("TypeError (line {line}): invalid '*' operands")),
            }
        }
        "<" | "<=" | ">" | ">=" => {
            if let (Some(sa), Some(sb)) = (a.as_str(), b.as_str()) {
                return Ok(Value::Bool(match op {
                    "<" => sa < sb,
                    "<=" => sa <= sb,
                    ">" => sa > sb,
                    _ => sa >= sb,
                }));
            }
            let (Some(x), Some(y)) = (num_val(a), num_val(b)) else {
                return Err(format!("TypeError (line {line}): numeric comparison expected"));
            };
            Ok(Value::Bool(match op {
                "<" => x < y,
                "<=" => x <= y,
                ">" => x > y,
                _ => x >= y,
            }))
        }
        "-" | "/" | "//" | "%" | "**" => {
            let (Some(x), Some(y)) = (num_val(a), num_val(b)) else {
                return Err(format!("TypeError (line {line}): expected numeric operands"));
            };
            match op {
                "-" => Ok(num_to_json(x - y)),
                "/" => {
                    if y == 0.0 { Err(format!("ZeroDivisionError (line {line})")) } else { Ok(num_to_json(x / y)) }
                }
                "//" => {
                    if y == 0.0 { Err(format!("ZeroDivisionError (line {line})")) } else { Ok(num_to_json((x / y).floor())) }
                }
                "%" => {
                    if y == 0.0 { Err(format!("ZeroDivisionError (line {line})")) } else { Ok(num_to_json(x % y)) }
                }
                _ => Ok(num_to_json(x.powf(y))),
            }
        }
        _ => Err(format!("Unknown operator '{op}'")),
    }
}
