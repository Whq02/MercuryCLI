use proc_macro::{Delimiter, Group, Ident, Literal, Punct, Spacing, Span, TokenStream, TokenTree};

const DERIVE: &str = "::mercury_boundary::derive::napi";

fn refuse(words: &str) -> TokenStream {
    format!("::core::compile_error!({words:?});").parse().unwrap()
}

fn fixed(source: &str) -> Vec<TokenTree> {
    source.parse::<TokenStream>().unwrap().into_iter().collect()
}

fn grouped(delimiter: Delimiter, tokens: Vec<TokenTree>) -> TokenTree {
    TokenTree::Group(Group::new(delimiter, tokens.into_iter().collect()))
}

fn named(tokens: &[TokenTree], word: &str) -> bool {
    tokens.iter().any(|token| matches!(token, TokenTree::Ident(ident) if ident.to_string() == word))
}

fn namespace() -> Option<String> {
    let package = std::env::var("CARGO_PKG_NAME").unwrap_or_default();
    match package.strip_prefix("mercury_") {
        Some("native") | None => None,
        Some(pack) => Some(pack.to_string()),
    }
}

fn attribute(args: &[TokenTree]) -> TokenStream {
    let mut inner: Vec<TokenTree> = args.to_vec();
    if !named(args, "namespace") {
        if let Some(pack) = namespace() {
            if !inner.is_empty() {
                inner.push(TokenTree::Punct(Punct::new(',', Spacing::Alone)));
            }
            inner.push(TokenTree::Ident(Ident::new("namespace", Span::call_site())));
            inner.push(TokenTree::Punct(Punct::new('=', Spacing::Alone)));
            inner.push(TokenTree::Literal(Literal::string(&pack)));
        }
    }
    let path: TokenStream = DERIVE.parse().unwrap();
    let mut body: Vec<TokenTree> = path.into_iter().collect();
    body.push(TokenTree::Group(Group::new(Delimiter::Parenthesis, inner.into_iter().collect())));
    let mut out = TokenStream::new();
    out.extend([TokenTree::Punct(Punct::new('#', Spacing::Alone)), TokenTree::Group(Group::new(Delimiter::Bracket, body.into_iter().collect()))]);
    out
}

fn arrow(signature: &[TokenTree]) -> Option<usize> {
    signature.windows(2).position(|pair| {
        matches!(&pair[0], TokenTree::Punct(dash) if dash.as_char() == '-' && dash.spacing() == Spacing::Joint)
            && matches!(&pair[1], TokenTree::Punct(angle) if angle.as_char() == '>')
    })
}

fn unguarded_task(returns: &[TokenTree]) -> bool {
    returns.iter().enumerate().any(|(at, token)| {
        matches!(token, TokenTree::Ident(ident) if ident.to_string() == "AsyncTask")
            && !matches!(returns.get(at + 2), Some(TokenTree::Ident(inner)) if inner.to_string() == "Guarded")
    })
}

#[proc_macro_attribute]
pub fn export(args: TokenStream, item: TokenStream) -> TokenStream {
    let args: Vec<TokenTree> = args.into_iter().collect();
    let mut tokens: Vec<TokenTree> = item.into_iter().collect();
    let mut out = attribute(&args);
    if !named(&tokens, "fn") {
        out.extend(tokens);
        return out;
    }
    let body = match tokens.pop() {
        Some(TokenTree::Group(group)) if group.delimiter() == Delimiter::Brace => group,
        _ => return refuse("#[export] goes on a function with a body, or on a struct as #[export(object)]"),
    };
    let (head, returns): (Vec<TokenTree>, Vec<TokenTree>) = match arrow(&tokens) {
        Some(at) => (tokens[..at].to_vec(), tokens[at + 2..].to_vec()),
        None => (tokens, fixed("()")),
    };
    if named(&returns, "where") {
        return refuse("#[export] takes no where clause: an exported function has no type parameters");
    }
    if unguarded_task(&returns) {
        return refuse("an exported task crosses the boundary guarded: write AsyncTask<Guarded<…>> and AsyncTask::new(Guarded(…))");
    }
    let fallible = matches!(returns.first(), Some(TokenTree::Ident(first)) if first.to_string() == "Result");
    let closure = |answers: &[TokenTree], block: TokenTree| -> Vec<TokenTree> {
        let mut tokens = fixed("move || ->");
        tokens.extend(answers.iter().cloned());
        tokens.push(block);
        tokens
    };
    let mut shell = fixed("->");
    let guarded = if fallible {
        shell.extend(returns.iter().cloned());
        closure(&returns, TokenTree::Group(body))
    } else {
        shell.extend(fixed("::mercury_boundary::Result<"));
        shell.extend(returns.iter().cloned());
        shell.extend(fixed(">"));
        let mut run = fixed("let answer:");
        run.extend(returns.iter().cloned());
        run.extend(fixed("="));
        run.push(grouped(Delimiter::Parenthesis, closure(&returns, TokenTree::Group(body))));
        run.extend(fixed("(); ::mercury_boundary::Result::Ok(answer)"));
        closure(&fixed("::mercury_boundary::Result<_>"), grouped(Delimiter::Brace, run))
    };
    let mut call = fixed("::mercury_boundary::caught");
    call.push(grouped(Delimiter::Parenthesis, guarded));
    shell.push(grouped(Delimiter::Brace, call));
    out.extend(head);
    out.extend(shell);
    out
}
