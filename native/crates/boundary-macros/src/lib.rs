use proc_macro::{Delimiter, Group, Ident, Literal, Punct, Spacing, Span, TokenStream, TokenTree};

const DERIVE: &str = "::mercury_boundary::derive::napi";

fn refuse(words: &str) -> TokenStream {
    format!("::core::compile_error!({words:?});").parse().unwrap()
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
        None => (tokens, "()".parse::<TokenStream>().unwrap().into_iter().collect()),
    };
    if named(&returns, "where") {
        return refuse("#[export] takes no where clause: an exported function has no type parameters");
    }
    if unguarded_task(&returns) {
        return refuse("an exported task crosses the boundary guarded: write AsyncTask<Guarded<…>> and AsyncTask::new(Guarded(…))");
    }
    let fallible = matches!(returns.first(), Some(TokenTree::Ident(first)) if first.to_string() == "Result");
    let returns: TokenStream = returns.into_iter().collect();
    let body = TokenStream::from(TokenTree::Group(body));
    let shell: TokenStream = if fallible {
        format!("-> {returns} {{ ::mercury_boundary::caught(move || -> {returns} {body}) }}")
    } else {
        format!("-> ::mercury_boundary::Result<{returns}> {{ ::mercury_boundary::caught(move || {{ let answer: {returns} = (move || -> {returns} {body})(); ::mercury_boundary::Result::Ok(answer) }}) }}")
    }
    .parse()
    .unwrap();
    out.extend(head);
    out.extend(shell);
    out
}
