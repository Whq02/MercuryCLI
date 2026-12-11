import type { ExtensionManifest } from "../manifest.js"
import type { McpBootstrapManifest } from "../../mcp-shapes/mcpServerRecords.js"

export const bundledMetadata: Record<string, { digest: string; contentHash: string; contributionsHash: string; manifest: ExtensionManifest; bootstrap?: McpBootstrapManifest; executables?: string[] }> = {
  "filmcraft": {
    "digest": "2abc73bfd1f00637",
    "contentHash": "sha256:6e28da36dcd684d9314fc554a03b6620e62bcdff4aa39c22520c780b6a1a8b9c",
    "contributionsHash": "sha256:7c902aab6e033c3808018d5fe01357c60f09ec44f02e94e85012a82ac464e04b",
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
    "digest": "6bd4a1365976d6b6",
    "contentHash": "sha256:22455f251187bf05f9546a8462695b84944de4bdb559498cbba30593a698f2fb",
    "contributionsHash": "sha256:cebf33358a82d7221e1f4c85ba3d36f10744e1531cf176117ca42a2dea797722",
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
    "digest": "fcd29d7acd28ebbf",
    "contentHash": "sha256:7fbf71c2beba9cf77930d09998de9a988fd6505295bd4239d4c8c243a3fb26ae",
    "contributionsHash": "sha256:20837289b98614ea2ede15e45f976727d87587144062e872f28a62accfd5d4e3",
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
