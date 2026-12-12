import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { InitializeParams } from 'vscode-languageserver-protocol'
import { mercuryLspEnabled } from '../mercuryLsp.js'

export function buildInitializeParams(workspaceFolder: string, initializationOptions: unknown): InitializeParams {
  const rootUri = pathToFileURL(workspaceFolder).href
  const bridge = mercuryLspEnabled()
  return {
    processId: process.pid,
    initializationOptions: initializationOptions ?? {},
    workspaceFolders: [{ uri: rootUri, name: basename(workspaceFolder) }],
    rootPath: workspaceFolder,
    rootUri,
    capabilities: {
      workspace: {
        configuration: true,
        workspaceFolders: false,
        ...(bridge ? { symbol: { dynamicRegistration: false } } : {}),
      },
      textDocument: {
        synchronization: {
          dynamicRegistration: false,
          willSave: false,
          willSaveWaitUntil: false,
          didSave: true,
        },
        publishDiagnostics: {
          relatedInformation: true,
          tagSupport: { valueSet: [1, 2] },
          versionSupport: false,
          codeDescriptionSupport: true,
          dataSupport: false,
        },
        hover: {
          dynamicRegistration: false,
          contentFormat: ['markdown', 'plaintext'],
        },
        definition: {
          dynamicRegistration: false,
          linkSupport: true,
        },
        references: {
          dynamicRegistration: false,
        },
        documentSymbol: {
          dynamicRegistration: false,
          hierarchicalDocumentSymbolSupport: true,
        },
        callHierarchy: {
          dynamicRegistration: false,
        },
        ...(bridge
          ? {
              implementation: {
                dynamicRegistration: false,
                linkSupport: true,
              },
              rename: {
                dynamicRegistration: false,
                prepareSupport: true,
              },
              codeAction: {
                dynamicRegistration: false,
                dataSupport: true,
                codeActionLiteralSupport: {
                  codeActionKind: {
                    valueSet: ['quickfix', 'refactor', 'source'],
                  },
                },
                resolveSupport: {
                  properties: ['edit'],
                },
              },
              diagnostic: {
                dynamicRegistration: false,
              },
            }
          : {}),
      },
      general: {
        positionEncodings: ['utf-16'],
      },
    },
  }
}
