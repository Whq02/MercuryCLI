use std::env;

fn main() {
    println!("cargo:rerun-if-changed=engine");
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap();
    let metal = os == "macos" && arch == "aarch64";
    let vulkan = env::var_os("CARGO_FEATURE_VULKAN").is_some();
    if vulkan {
        assert!(
            os == "windows" && arch == "x86_64",
            "the Vulkan pack targets Windows x64"
        );
    }
    let mut config = cmake::Config::new("engine");
    config
        .profile("Release")
        .define("CMAKE_POLICY_VERSION_MINIMUM", "3.5")
        .define("CMAKE_INSTALL_LIBDIR", "lib")
        .define("CMAKE_POSITION_INDEPENDENT_CODE", "ON")
        .define("GGML_NATIVE", "OFF")
        .define("GGML_OPENMP", "OFF")
        .define("GGML_BLAS", if os == "macos" { "ON" } else { "OFF" })
        .define("GGML_METAL", if metal { "ON" } else { "OFF" })
        .define("GGML_METAL_EMBED_LIBRARY", "ON");
    for (name, value) in env::vars().filter(|(k, _)| {
        k.starts_with("GGML_")
            || k.starts_with("CMAKE_C_COMPILER")
            || k.starts_with("CMAKE_CXX_COMPILER")
    }) {
        println!("cargo:rerun-if-env-changed={name}");
        config.define(name, value);
    }
    config.define("GGML_VULKAN", if vulkan { "ON" } else { "OFF" });
    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let features = env::var("CARGO_CFG_TARGET_FEATURE").unwrap_or_default();
        let (crt, runtime) = if features.split(',').any(|feature| feature == "crt-static") {
            ("/MT", "MultiThreaded")
        } else {
            ("/MD", "MultiThreadedDLL")
        };
        let release = format!("{crt} /O2 /Ob2 /DNDEBUG");
        config
            .define("CMAKE_MSVC_RUNTIME_LIBRARY", runtime)
            .define("CMAKE_C_FLAGS_RELEASE", &release)
            .define("CMAKE_CXX_FLAGS_RELEASE", format!("{release} /EHsc"));
    }
    let dst = config.build();
    println!("cargo:rustc-link-search=native={}/lib", dst.display());
    for lib in [
        "mercury_asr",
        "whisper",
        "parakeet",
        "ggml",
        "ggml-cpu",
        "ggml-base",
    ] {
        println!("cargo:rustc-link-lib=static={lib}");
    }
    if os == "macos" {
        println!("cargo:rustc-link-lib=c++");
        println!("cargo:rustc-link-lib=static=ggml-blas");
        println!("cargo:rustc-link-lib=framework=Accelerate");
        if metal {
            println!("cargo:rustc-link-lib=static=ggml-metal");
            for lib in ["Metal", "MetalKit", "Foundation"] {
                println!("cargo:rustc-link-lib=framework={lib}");
            }
        }
    } else if os == "windows" {
        println!("cargo:rustc-link-lib=advapi32");
    } else {
        println!("cargo:rustc-link-lib=stdc++");
    }
    if vulkan {
        println!("cargo:rerun-if-env-changed=VULKAN_SDK");
        let sdk =
            env::var("VULKAN_SDK").expect("VULKAN_SDK must name the installed x64 Vulkan SDK");
        println!("cargo:rustc-link-search=native={sdk}/Lib");
        println!("cargo:rustc-link-lib=static=ggml-vulkan");
        println!("cargo:rustc-link-lib=vulkan-1");
    }
}
