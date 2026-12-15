import type { BundledManifest } from "../manifest.js"
import type { McpBootstrapManifest } from "../../mcp-shapes/mcpServerRecords.js"

export const bundledMetadata: Record<string, { digest: string; contentHash: string; contributionsHash: string; manifest: BundledManifest; bootstrap?: McpBootstrapManifest; executables?: string[] }> = {
  "filmcraft": {
    "digest": "8cc1a5f25fcfd373",
    "contentHash": "sha256:4c757c36f5c8ec85960deec13b24ef59dc27a0ca66119b48a5b2bc7dc8e05a7c",
    "contributionsHash": "sha256:c952e1ac961dbda1a50b26e5b051e9148d3ace14018b7a7d06dfca494e78eef4",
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
    "digest": "494a5086531c4368",
    "contentHash": "sha256:715a86ed8b56e4bb201d796119b7caf9fa606d389f51bb8e97178e43124ddb5b",
    "contributionsHash": "sha256:b49f639cca8a5767bcf27640cf486be3701c6d15d632c955f8a989d70d4a4477",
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
    "digest": "6a35e6875810b511",
    "contentHash": "sha256:ef44b95ddea523229d3b7f49d262b14a834b4b4e19a7de08833505da3c4052b0",
    "contributionsHash": "sha256:6db88e8f4a141816f334c1853086f7e5e051a1c60be4b8b43e63275948e49ff6",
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
  },
  "computerpilot": {
    "digest": "14bd9be8caf7d616",
    "contentHash": "sha256:976ce129b33a244daaf8300b261020f5f5f790247f43b22309e2f08eb89c9cfb",
    "contributionsHash": "sha256:ba825e5f9aaf328b12614071e4ce865af60880946b5a361c473978b81903e3ff",
    "manifest": {
      "name": "computerpilot",
      "version": "1.0.0",
      "description": "A small message bar while Mercury uses your screen: type to Mercury or stop it without coming back to the terminal. Mercury cannot see it or click it.",
      "contributes": {
        "companion": "computer"
      }
    }
  }
}
