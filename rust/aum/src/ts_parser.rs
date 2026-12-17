use oxc_allocator::Allocator;
use oxc_ast::ast::{
    ArrayExpressionElement, Class, ClassElement, Declaration, Expression, ObjectPropertyKind,
    PropertyKey, Statement, UnaryOperator,
};
use oxc_parser::Parser;
use oxc_span::SourceType;
use serde_json::{Map, Value};

#[derive(Debug)]
pub enum TsAstParseError {
    Syntax(String),
    DynamicRuntimeRequired(String),
    NoAgentClassFound,
}

fn prop_key_name(key: &PropertyKey<'_>) -> Option<String> {
    match key {
        PropertyKey::StaticIdentifier(id) => Some(id.name.to_string()),
        PropertyKey::StringLiteral(s) => s.value.as_str().map(ToString::to_string),
        PropertyKey::NumericLiteral(n) => Some(n.value.to_string()),
        _ => None,
    }
}

fn eval_static_expr(expr: &Expression<'_>) -> Result<Value, TsAstParseError> {
    match expr {
        Expression::StringLiteral(s) => {
            let text = s
                .value
                .as_str()
                .ok_or_else(|| TsAstParseError::DynamicRuntimeRequired("Unsupported surrogate string".into()))?;
            Ok(Value::String(text.to_string()))
        }
        Expression::BooleanLiteral(b) => Ok(Value::Bool(b.value)),
        Expression::NullLiteral(_) => Ok(Value::Null),
        Expression::NumericLiteral(n) => {
            let v = n.value;
            if v.fract() == 0.0 && v >= (i64::MIN as f64) && v <= (i64::MAX as f64) {
                Ok(Value::Number(serde_json::Number::from(v as i64)))
            } else {
                serde_json::Number::from_f64(v)
                    .map(Value::Number)
                    .ok_or_else(|| TsAstParseError::DynamicRuntimeRequired("Non-finite number".into()))
            }
        }
        Expression::UnaryExpression(u) => match u.operator {
            UnaryOperator::UnaryNegation => match eval_static_expr(&u.argument)? {
                Value::Number(n) => {
                    if let Some(i) = n.as_i64() {
                        Ok(Value::Number(serde_json::Number::from(-i)))
                    } else if let Some(f) = n.as_f64() {
                        serde_json::Number::from_f64(-f)
                            .map(Value::Number)
                            .ok_or_else(|| TsAstParseError::DynamicRuntimeRequired("Invalid float".into()))
                    } else {
                        Err(TsAstParseError::DynamicRuntimeRequired("Unsupported negation".into()))
                    }
                }
                _ => Err(TsAstParseError::DynamicRuntimeRequired("Non-numeric unary negation".into())),
            },
            _ => Err(TsAstParseError::DynamicRuntimeRequired("Unsupported unary expression".into())),
        },
        Expression::TemplateLiteral(t) if t.expressions.is_empty() => {
            let joined = t
                .quasis
                .iter()
                .map(|q| {
                    q.value
                        .cooked
                        .as_ref()
                        .and_then(|c| c.as_str())
                        .unwrap_or_else(|| q.value.raw.as_str())
                })
                .collect::<Vec<_>>()
                .join("");
            Ok(Value::String(joined))
        }
        Expression::ArrayExpression(arr) => {
            let mut out = Vec::with_capacity(arr.elements.len());
            for el in &arr.elements {
                match el {
                    ArrayExpressionElement::SpreadElement(_) | ArrayExpressionElement::Elision(_) => {
                        return Err(TsAstParseError::DynamicRuntimeRequired("Array spread/elision".into()));
                    }
                    _ => {
                        if let Some(expr) = el.as_expression() {
                            out.push(eval_static_expr(expr)?);
                        } else {
                            return Err(TsAstParseError::DynamicRuntimeRequired("Non-expression element".into()));
                        }
                    }
                }
            }
            Ok(Value::Array(out))
        }
        Expression::ObjectExpression(obj) => {
            let mut map = Map::new();
            for prop in &obj.properties {
                match prop {
                    ObjectPropertyKind::ObjectProperty(p) => {
                        let k = prop_key_name(&p.key).ok_or_else(|| {
                            TsAstParseError::DynamicRuntimeRequired("Unsupported object property key".into())
                        })?;
                        let v = eval_static_expr(&p.value)?;
                        map.insert(k, v);
                    }
                    ObjectPropertyKind::MethodProperty(_) => {
                        return Err(TsAstParseError::DynamicRuntimeRequired("Object method property".into()));
                    }
                    ObjectPropertyKind::SpreadProperty(_) => {
                        return Err(TsAstParseError::DynamicRuntimeRequired("Object spread property".into()));
                    }
                }
            }
            Ok(Value::Object(map))
        }
        Expression::ParenthesizedExpression(p) => eval_static_expr(&p.expression),
        Expression::TSAsExpression(t) => eval_static_expr(&t.expression),
        Expression::TSSatisfiesExpression(t) => eval_static_expr(&t.expression),
        Expression::TSNonNullExpression(t) => eval_static_expr(&t.expression),
        Expression::TSTypeAssertion(t) => eval_static_expr(&t.expression),
        _ => Err(TsAstParseError::DynamicRuntimeRequired("Dynamic expression inside class field".into())),
    }
}

fn is_layer_key(name: &str) -> bool {
    matches!(
        name,
        "L" | "LLM"
            | "llm"
            | "I"
            | "Integration"
            | "integration"
            | "A"
            | "Agent"
            | "agent"
            | "T"
            | "Tools"
            | "tools"
            | "E"
            | "Environment"
            | "environment"
    )
}

fn extract_from_class(class: &Class<'_>) -> Result<Value, TsAstParseError> {
    let mut map = Map::new();
    for el in &class.body.body {
        if let ClassElement::PropertyDefinition(prop) = el {
            let Some(key_name) = prop_key_name(&prop.key) else {
                continue;
            };
            if is_layer_key(&key_name) {
                let val = prop.value.as_ref().ok_or_else(|| {
                    TsAstParseError::DynamicRuntimeRequired(format!("Uninitialized property '{key_name}'"))
                })?;
                map.insert(key_name, eval_static_expr(val)?);
            }
        }
    }
    if map.is_empty() {
        return Err(TsAstParseError::NoAgentClassFound);
    }
    Ok(Value::Object(map))
}

fn find_class_in_stmt<'a>(stmt: &'a Statement<'a>) -> Option<&'a Class<'a>> {
    match stmt {
        Statement::ClassDeclaration(c) => Some(c),
        Statement::ExportDeclaration(e) => match &e.declaration {
            Declaration::ClassDeclaration(c) => Some(c),
            _ => None,
        },
        Statement::ExportDefaultDeclaration(e) => match &e.declaration {
            oxc_ast::ast::ExportDefaultDeclarationKind::ClassDeclaration(c) => Some(c),
            _ => None,
        },
        _ => None,
    }
}

/// Statically parses a TypeScript/JavaScript OOP class (`class DemoAgent extends liate`)
/// into a raw AUM JSON Value with ZERO code evaluation (`new Function` / `eval`).
pub fn parse_ts_class_static(source: &str) -> Result<Value, TsAstParseError> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::ts()).parse();
    if parsed.fatal_error || parsed.diagnostics.has_errors() {
        let msg = parsed
            .diagnostics
            .errors()
            .next()
            .map(|e| e.to_string())
            .unwrap_or_else(|| "TypeScript parse error".to_string());
        return Err(TsAstParseError::Syntax(msg));
    }

    for stmt in &parsed.program.body {
        if let Some(cls) = find_class_in_stmt(stmt) {
            return extract_from_class(cls);
        }
    }

    Err(TsAstParseError::NoAgentClassFound)
}
