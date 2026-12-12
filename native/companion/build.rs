use serde_json::Value;
use std::{env, fs, path::PathBuf};

const SCHEMA: &str = "../../src/integrations/desktop/companionWire.json";

fn fields(shape: &Value) -> String {
    shape
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, value)| {
            let kind = match value {
                Value::String(_) if name.ends_with('?') => "Option<String>",
                Value::String(_) => "String",
                Value::Number(_) if name == "id" => "u64",
                Value::Number(_) => "f64",
                Value::Bool(_) => "bool",
                Value::Array(_) => "Vec<Line>",
                Value::Object(_) if name == "work?" => "Option<Work>",
                _ => panic!("unsupported field: {name}"),
            };
            let name = name.trim_end_matches('?');
            format!("{name}: {kind},")
        })
        .collect()
}

fn main() {
    println!("cargo:rerun-if-changed={SCHEMA}");
    let spec: Value = serde_json::from_str(&fs::read_to_string(SCHEMA).unwrap()).unwrap();
    let mut rust = String::new();
    for (key, name) in [("version", "VERSION"), ("maxFrameBytes", "FRAME_LIMIT"), ("maxTextBytes", "TEXT_LIMIT")] {
        rust.push_str(&format!("const {name}: usize = {};\n", spec[key]));
    }
    for (key, val) in spec["mark"].as_object().unwrap() {
        let number = val.as_str().map_or_else(|| val.to_string(), |rgb| rgb.replace('#', "0x"));
        rust.push_str(&format!("const {}: usize = {number};\n", key.to_uppercase()));
    }
    rust.push_str(&format!("#[derive(Debug,Deserialize)] #[serde(deny_unknown_fields)] struct Line {{ {} }}\n", fields(&spec["toBar"]["lines"]["items"][0])));
    rust.push_str(&format!("#[derive(Debug,Deserialize)] #[serde(deny_unknown_fields)] struct Work {{ {} }}\n", fields(&spec["toBar"]["hello"]["work?"])));
    for (key, name, derive) in [("toBar", "Request", "Deserialize"), ("fromBar", "Event", "Serialize")] {
        rust.push_str(&format!("#[derive(Debug,{derive})] #[serde(tag=\"type\",rename_all=\"camelCase\",deny_unknown_fields)] enum {name} {{\n"));
        for (tag, shape) in spec[key].as_object().unwrap() {
            let variant = tag[..1].to_uppercase() + &tag[1..];
            rust.push_str(&format!("{variant} {{ {} }},\n", fields(shape)));
        }
        rust.push_str("}\n");
    }
    fs::write(PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("wire.rs"), rust).unwrap();
}
