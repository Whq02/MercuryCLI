import type { ExtensionManifest } from "../manifest.js"
import type { McpBootstrapManifest } from "../../mcp-shapes/mcpServerRecords.js"

export const bundledMetadata: Record<string, { digest: string; contentHash: string; contributionsHash: string; manifest: ExtensionManifest; bootstrap?: McpBootstrapManifest; executables?: string[] }> = {
  "filmcraft": {
    "digest": "8e3d09cfe3c3b69b",
    "contentHash": "sha256:446614d30fb0eb02c7e1d586fc20e782a3f8c4cb2f5c0a4ca487a7f45177fb94",
    "contributionsHash": "sha256:116a69e224f66ffb66bb827e3a2fa710264f455cacf8a5a779ca4e2a25129a1c",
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
          "description": "Install FilmCraft 0.21.1. Asks before downloading; does not open the app.",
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
    "digest": "9d7aa8ff44829641",
    "contentHash": "sha256:cac8afaf145ec75958ab8a7e03651e0aa2a44119488781dd75bba3111e778242",
    "contributionsHash": "sha256:88f0f6ace1c70e89162d16ab959370d88aff2f7adb6fd4770c52a41d98a9b599",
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
          "description": "Install PhotoCraft 0.24.6. Asks before downloading; does not open the app.",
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
    "digest": "f84c819c344bb2f6",
    "contentHash": "sha256:7a0b7c1d96223463206e9804e29a42de86a133da5bb852c1678b5f6a59e04201",
    "contributionsHash": "sha256:caa5b3c3abbd2fadfc1b70ce6ca105c614a4703405a624b06cfee942cb1c81de",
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
          "description": "Install LightCraft 0.22.0. Asks before downloading; does not open the app.",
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
