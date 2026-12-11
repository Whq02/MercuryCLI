import type { ExtensionManifest } from "../manifest.js"
import type { McpBootstrapManifest } from "../../mcp-shapes/mcpServerRecords.js"

export const bundledMetadata: Record<string, { digest: string; contentHash: string; contributionsHash: string; manifest: ExtensionManifest; bootstrap?: McpBootstrapManifest; executables?: string[] }> = {
  "filmcraft": {
    "digest": "19e4e11071cf46fd",
    "contentHash": "sha256:efb07ea7332873db401d0d00aaa179cb051b104450f66ee7525fa45dea0ee497",
    "contributionsHash": "sha256:caaf555dace18d8c9876159a4b68fee397731dbdd16933b6644af8ab79dae6da",
    "manifest": {
      "name": "filmcraft",
      "version": "0.21.1",
      "description": "Edit the open FilmCraft project through its command server.",
      "contributes": {
        "skills": [
          "./skills"
        ],
        "servers": {
          "app": {
            "type": "stdio",
            "command": "${MERCURY_NODE}",
            "args": [
              "${MERCURY_EXTENSION_ROOT}/server/bridge.mjs"
            ]
          }
        }
      },
      "needs": {
        "network": [
          "github.com",
          "release-assets.githubusercontent.com"
        ]
      }
    },
    "bootstrap": {
      "serverInfo": {
        "name": "filmcraft-bootstrap",
        "version": "0.21.1"
      },
      "capabilities": {
        "tools": {
          "listChanged": true
        },
        "resources": {
          "subscribe": true,
          "listChanged": true
        },
        "prompts": {
          "listChanged": true
        },
        "logging": {}
      },
      "instructions": "Use craft_status, then request craft_install if needed. Attach to the user's window with craft_connect. Never silently choose headless.",
      "tools": [
        {
          "name": "craft_status",
          "description": "Check FilmCraft installation without downloading or opening it.",
          "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": true,
            "openWorldHint": false
          }
        },
        {
          "name": "craft_install",
          "description": "Install FilmCraft 0.21.1. The download needs this session's permission, which Sovereign mode gives without asking; does not open the app.",
          "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": false,
            "destructiveHint": false,
            "openWorldHint": true
          }
        },
        {
          "name": "craft_connect",
          "description": "Attach to the FilmCraft window or launch it. Headless opens a separate session.",
          "inputSchema": {
            "type": "object",
            "properties": {
              "mode": {
                "type": "string",
                "enum": [
                  "attach",
                  "launch",
                  "headless"
                ],
                "default": "attach",
                "description": "attach to the window the user has open; launch a new window; headless runs a separate session with no window"
              },
              "endpoint": {
                "type": "string",
                "description": "The control address of a window to attach to, 127.0.0.1:<port>; omitted, the default port"
              },
              "project": {
                "type": "string",
                "description": "FilmCraft: the project file to open or expect"
              },
              "library": {
                "type": "string",
                "description": "LightCraft: the absolute library path"
              },
              "tokenFile": {
                "type": "string",
                "description": "attach: the private file holding the control token of a window the user started by hand (FilmCraft, PhotoCraft); launch creates its own"
              },
              "readRoot": {
                "type": "string",
                "description": "PhotoCraft: the directory the session may read"
              },
              "writeRoot": {
                "type": "string",
                "description": "PhotoCraft: the directory the session may write"
              }
            },
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": false,
            "destructiveHint": false,
            "openWorldHint": false
          }
        }
      ]
    }
  },
  "photocraft": {
    "digest": "093b24ad6ae44f74",
    "contentHash": "sha256:88995e9c6113d590944bdc1d42f9092971f2203d78866b826d227905d131250d",
    "contributionsHash": "sha256:0a2a2e4a53d7ee5913b2542351d848c7bae1a55e6d148303bb2726bbf0841c60",
    "manifest": {
      "name": "photocraft",
      "version": "0.24.6",
      "description": "Edit the open PhotoCraft document through its command server.",
      "contributes": {
        "skills": [
          "./skills"
        ],
        "servers": {
          "app": {
            "command": "${MERCURY_NODE}",
            "args": [
              "${MERCURY_EXTENSION_ROOT}/server/bridge.mjs"
            ]
          }
        }
      },
      "needs": {
        "network": [
          "github.com",
          "release-assets.githubusercontent.com",
          "objects.githubusercontent.com"
        ]
      }
    },
    "bootstrap": {
      "serverInfo": {
        "name": "photocraft-bootstrap",
        "version": "0.24.6"
      },
      "capabilities": {
        "tools": {
          "listChanged": true
        },
        "resources": {
          "subscribe": true,
          "listChanged": true
        },
        "prompts": {
          "listChanged": true
        },
        "logging": {}
      },
      "instructions": "Use craft_status, then request craft_install if needed. Attach to the user's window with craft_connect. Never silently choose headless.",
      "tools": [
        {
          "name": "craft_status",
          "description": "Check PhotoCraft installation without downloading or opening it.",
          "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": true,
            "openWorldHint": false
          }
        },
        {
          "name": "craft_install",
          "description": "Install PhotoCraft 0.24.6. The download needs this session's permission, which Sovereign mode gives without asking; does not open the app.",
          "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": false,
            "destructiveHint": false,
            "openWorldHint": true
          }
        },
        {
          "name": "craft_connect",
          "description": "Attach to the PhotoCraft window or launch it. Headless opens a separate session.",
          "inputSchema": {
            "type": "object",
            "properties": {
              "mode": {
                "type": "string",
                "enum": [
                  "attach",
                  "launch",
                  "headless"
                ],
                "default": "attach",
                "description": "attach to the window the user has open; launch a new window; headless runs a separate session with no window"
              },
              "endpoint": {
                "type": "string",
                "description": "The control address of a window to attach to, 127.0.0.1:<port>; omitted, the default port"
              },
              "project": {
                "type": "string",
                "description": "FilmCraft: the project file to open or expect"
              },
              "library": {
                "type": "string",
                "description": "LightCraft: the absolute library path"
              },
              "tokenFile": {
                "type": "string",
                "description": "attach: the private file holding the control token of a window the user started by hand (FilmCraft, PhotoCraft); launch creates its own"
              },
              "readRoot": {
                "type": "string",
                "description": "PhotoCraft: the directory the session may read"
              },
              "writeRoot": {
                "type": "string",
                "description": "PhotoCraft: the directory the session may write"
              }
            },
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": false,
            "destructiveHint": false,
            "openWorldHint": false
          }
        }
      ]
    }
  },
  "lightcraft": {
    "digest": "7a92e43a66135678",
    "contentHash": "sha256:50bc655035af91d4bd510fdf3df670642b6b5ebafe77d44396fcdd23f6ee80da",
    "contributionsHash": "sha256:e8251e6d2f5f1807bd40f1fed4f5eeecd1ff24faa991cdcca5cb2228ccc72358",
    "manifest": {
      "name": "lightcraft",
      "version": "0.22.0",
      "description": "Develop photos in the open LightCraft library.",
      "contributes": {
        "skills": [
          "./skills"
        ],
        "servers": {
          "app": {
            "command": "${MERCURY_NODE}",
            "args": [
              "${MERCURY_EXTENSION_ROOT}/server/bridge.mjs"
            ]
          }
        }
      },
      "needs": {
        "network": [
          "github.com",
          "release-assets.githubusercontent.com"
        ]
      }
    },
    "bootstrap": {
      "serverInfo": {
        "name": "lightcraft-bootstrap",
        "version": "0.22.0"
      },
      "capabilities": {
        "tools": {
          "listChanged": true
        },
        "resources": {
          "subscribe": true,
          "listChanged": true
        },
        "prompts": {
          "listChanged": true
        },
        "logging": {}
      },
      "instructions": "Use craft_status, then request craft_install if needed. Attach to the user's window with craft_connect. Never silently choose headless.",
      "tools": [
        {
          "name": "craft_status",
          "description": "Check LightCraft installation without downloading or opening it.",
          "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": true,
            "openWorldHint": false
          }
        },
        {
          "name": "craft_install",
          "description": "Install LightCraft 0.22.0. The download needs this session's permission, which Sovereign mode gives without asking; does not open the app.",
          "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": false,
            "destructiveHint": false,
            "openWorldHint": true
          }
        },
        {
          "name": "craft_connect",
          "description": "Attach to the LightCraft window or launch it. Headless opens a separate session.",
          "inputSchema": {
            "type": "object",
            "properties": {
              "mode": {
                "type": "string",
                "enum": [
                  "attach",
                  "launch",
                  "headless"
                ],
                "default": "attach",
                "description": "attach to the window the user has open; launch a new window; headless runs a separate session with no window"
              },
              "endpoint": {
                "type": "string",
                "description": "The control address of a window to attach to, 127.0.0.1:<port>; omitted, the default port"
              },
              "project": {
                "type": "string",
                "description": "FilmCraft: the project file to open or expect"
              },
              "library": {
                "type": "string",
                "description": "LightCraft: the absolute library path"
              },
              "tokenFile": {
                "type": "string",
                "description": "attach: the private file holding the control token of a window the user started by hand (FilmCraft, PhotoCraft); launch creates its own"
              },
              "readRoot": {
                "type": "string",
                "description": "PhotoCraft: the directory the session may read"
              },
              "writeRoot": {
                "type": "string",
                "description": "PhotoCraft: the directory the session may write"
              }
            },
            "additionalProperties": false
          },
          "annotations": {
            "readOnlyHint": false,
            "destructiveHint": false,
            "openWorldHint": false
          }
        }
      ]
    }
  },
  "mercury-media": {
    "digest": "657c9c647b30ccec",
    "contentHash": "sha256:ebeab7af93c29043c839964167945fe2b2fd12917092d49884f0ad0a94e7528e",
    "contributionsHash": "sha256:926dedaa5aa95c6a8116233d05e3cd9e04c3fe25d89909108e093ac1eeb4d1a4",
    "manifest": {
      "name": "mercury-media",
      "version": "0.1.0",
      "description": "Generate images and video with local models. /imagesetup",
      "contributes": {
        "servers": {
          "engine": {
            "type": "stdio",
            "command": "${MERCURY_NODE}",
            "args": [
              "${MERCURY_EXTENSION_ROOT}/server/server.js"
            ]
          }
        }
      }
    },
    "executables": [
      "server/media-memory"
    ]
  },
  "paraphrase": {
    "digest": "e818f46b9ab681d9",
    "contentHash": "sha256:989f3d2102ac491175054badc7a480336032cff3c48b223a70a8494af1602078",
    "contributionsHash": "sha256:50216cae7b101d9e89c8ec2bf4c0846e12ce4ed47d9a3dd383e671a681c410c2",
    "manifest": {
      "name": "paraphrase",
      "version": "1.0.0",
      "description": "Paraphrase prose: the text is sent to scribbr.co.uk, whose tool runs on QuillBot, in pieces of up to 125 words. Scribbr's terms do not permit automated use: turning this on is at your own risk.",
      "contributes": {
        "skills": [
          "./skills"
        ]
      },
      "needs": {
        "network": [
          "www.scribbr.co.uk",
          "quillbot.scribbr.co.uk"
        ]
      }
    }
  }
}
