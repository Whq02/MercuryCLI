export type CoverageExceptionKind = 'unrenderable' | 'unmigrated'

export type CoverageExceptionRange = {
  readonly start: number
  readonly end: number
  readonly kind: CoverageExceptionKind
  readonly reason: string
  readonly asyncTiming?: true
}

export const TOOL_CARD_COVERAGE_EXCEPTIONS: Readonly<Record<string, readonly CoverageExceptionRange[]>> = {
  "src/engine/user-input/BashModeProgress.tsx": [
    {
      "start": 43,
      "end": 43,
      "kind": "unmigrated",
      "reason": "Registered bashToolView progress dispatch activates when Bash migrates in Stage 1"
    }
  ],
  "src/permissions/cards/ConsentBodyText.tsx": [
    {
      "start": 37,
      "end": 39,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/FallbackPermissionRequest.tsx": [
    {
      "start": 28,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 32,
      "end": 32,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 88,
      "end": 109,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    }
  ],
  "src/permissions/cards/MediaPermissionRequest.tsx": [
    {
      "start": 13,
      "end": 28,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionDecisionDebugInfo.tsx": [
    {
      "start": 19,
      "end": 21,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 26,
      "end": 31,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 33,
      "end": 34,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 38,
      "end": 41,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 43,
      "end": 43,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 47,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 52,
      "end": 52,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 55,
      "end": 64,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 68,
      "end": 70,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 75,
      "end": 76,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 78,
      "end": 84,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 86,
      "end": 104,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 106,
      "end": 110,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 112,
      "end": 117,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 119,
      "end": 143,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 145,
      "end": 146,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 149,
      "end": 153,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 158,
      "end": 160,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 165,
      "end": 171,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 173,
      "end": 176,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 178,
      "end": 179,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 181,
      "end": 196,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 198,
      "end": 210,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 212,
      "end": 227,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionDialog.tsx": [
    {
      "start": 47,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 55,
      "end": 57,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 86,
      "end": 88,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionExplanation.tsx": [
    {
      "start": 55,
      "end": 65,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 67,
      "end": 67,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 75,
      "end": 94,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 111,
      "end": 115,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 120,
      "end": 121,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 124,
      "end": 125,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 128,
      "end": 136,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionPrompt.tsx": [
    {
      "start": 49,
      "end": 54,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 56,
      "end": 58,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 61,
      "end": 62,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 70,
      "end": 70,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 73,
      "end": 73,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 77,
      "end": 83,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 91,
      "end": 92,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 121,
      "end": 129,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionRequest.tsx": [
    {
      "start": 106,
      "end": 108,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 113,
      "end": 115,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 118,
      "end": 128,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 132,
      "end": 138,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 141,
      "end": 141,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 143,
      "end": 146,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 148,
      "end": 165,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 173,
      "end": 176,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 206,
      "end": 206,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionRequestTitle.tsx": [
    {
      "start": 32,
      "end": 32,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/PermissionRuleExplanation.tsx": [
    {
      "start": 21,
      "end": 34,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 36,
      "end": 43,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 45,
      "end": 49,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 62,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 83,
      "end": 99,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 102,
      "end": 122,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 126,
      "end": 135,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 138,
      "end": 152,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 156,
      "end": 157,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/RemotePathSubtitle.tsx": [
    {
      "start": 4,
      "end": 16,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 18,
      "end": 18,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/apollo-review/ApolloReviewPermissionRequest.tsx": [
    {
      "start": 74,
      "end": 86,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 88,
      "end": 93,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 96,
      "end": 99,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 113,
      "end": 115,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/PreviewBox.tsx": [
    {
      "start": 29,
      "end": 32,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 34,
      "end": 37,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 41,
      "end": 43,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 46,
      "end": 52,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 54,
      "end": 56,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 58,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 63,
      "end": 67,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 69,
      "end": 75,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 77,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 81,
      "end": 83,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 85,
      "end": 86,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 88,
      "end": 97,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 101,
      "end": 114,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 116,
      "end": 119,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/PreviewQuestionView.tsx": [
    {
      "start": 53,
      "end": 69,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 71,
      "end": 73,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 75,
      "end": 78,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 80,
      "end": 83,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 85,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 88,
      "end": 92,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 94,
      "end": 99,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 102,
      "end": 105,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 107,
      "end": 108,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 110,
      "end": 130,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 132,
      "end": 144,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 146,
      "end": 150,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 152,
      "end": 154,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 156,
      "end": 161,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 163,
      "end": 168,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 170,
      "end": 171,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 173,
      "end": 180,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 182,
      "end": 186,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 188,
      "end": 188,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 190,
      "end": 195,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 197,
      "end": 201,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 203,
      "end": 204,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 206,
      "end": 216,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 218,
      "end": 221,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 223,
      "end": 226,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 228,
      "end": 245,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 247,
      "end": 260,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 262,
      "end": 262,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 264,
      "end": 271,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 274,
      "end": 284,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 286,
      "end": 302,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 305,
      "end": 312,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 322,
      "end": 334,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 336,
      "end": 339,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 341,
      "end": 342,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 346,
      "end": 355,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 367,
      "end": 388,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 390,
      "end": 390,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 392,
      "end": 392,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 394,
      "end": 394,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 398,
      "end": 400,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 415,
      "end": 415,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 417,
      "end": 428,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 430,
      "end": 430,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 433,
      "end": 436,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 438,
      "end": 438,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 441,
      "end": 444,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 447,
      "end": 452,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 454,
      "end": 454,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 457,
      "end": 461,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 464,
      "end": 467,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 470,
      "end": 473,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 476,
      "end": 480,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/QuestionNavigationBar.tsx": [
    {
      "start": 26,
      "end": 26,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 31,
      "end": 37,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 59,
      "end": 59,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 71,
      "end": 71,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 77,
      "end": 81,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 83,
      "end": 83,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 85,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/QuestionPermissionRequest.tsx": [
    {
      "start": 47,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 53,
      "end": 55,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 61,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 105,
      "end": 109,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 119,
      "end": 122,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 124,
      "end": 127,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 130,
      "end": 135,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 137,
      "end": 143,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 145,
      "end": 154,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 157,
      "end": 161,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 171,
      "end": 181,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 186,
      "end": 189,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 191,
      "end": 194,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 196,
      "end": 198,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 200,
      "end": 200,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 203,
      "end": 211,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 213,
      "end": 216,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 218,
      "end": 234,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 237,
      "end": 247,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 284,
      "end": 284,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 290,
      "end": 290,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 307,
      "end": 308,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 315,
      "end": 317,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 321,
      "end": 325,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 327,
      "end": 328,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 337,
      "end": 340,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 346,
      "end": 351,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 353,
      "end": 353,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 357,
      "end": 359,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 363,
      "end": 366,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 368,
      "end": 374,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 378,
      "end": 385,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 391,
      "end": 395,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 401,
      "end": 403,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 409,
      "end": 415,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 417,
      "end": 426,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 432,
      "end": 433,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 437,
      "end": 439,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 449,
      "end": 461,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 490,
      "end": 492,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 494,
      "end": 499,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/QuestionView.tsx": [
    {
      "start": 77,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 81,
      "end": 81,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 83,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 90,
      "end": 90,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 93,
      "end": 93,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 144,
      "end": 149,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 158,
      "end": 158,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 160,
      "end": 160,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 163,
      "end": 163,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 170,
      "end": 175,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 177,
      "end": 179,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 186,
      "end": 191,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 193,
      "end": 193,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 199,
      "end": 209,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 211,
      "end": 216,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 223,
      "end": 223,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 231,
      "end": 233,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 276,
      "end": 288,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 290,
      "end": 295,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 298,
      "end": 305,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 307,
      "end": 315,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 317,
      "end": 322,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 339,
      "end": 344,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 349,
      "end": 351,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    }
  ],
  "src/permissions/cards/ask-user-question/SubmitQuestionsView.tsx": [
    {
      "start": 29,
      "end": 39,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 41,
      "end": 62,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 64,
      "end": 78,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 80,
      "end": 96,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 99,
      "end": 104,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/askUserQuestionParts.tsx": [
    {
      "start": 29,
      "end": 47,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 49,
      "end": 54,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 56,
      "end": 58,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 115,
      "end": 115,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 138,
      "end": 142,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 144,
      "end": 156,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/ask-user-question/previewQuestionBody.tsx": [
    {
      "start": 30,
      "end": 45,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 47,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 52,
      "end": 58,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 60,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 81,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 87,
      "end": 101,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/bash/ShellPermissionRequest.tsx": [
    {
      "start": 43,
      "end": 48,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 51,
      "end": 51,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 61,
      "end": 62,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 66,
      "end": 66,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 89,
      "end": 91,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 136,
      "end": 136,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 150,
      "end": 151,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 159,
      "end": 160,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 166,
      "end": 169,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 200,
      "end": 206,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 208,
      "end": 211,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 213,
      "end": 227,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 229,
      "end": 230,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 232,
      "end": 234,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 246,
      "end": 246,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 271,
      "end": 276,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 281,
      "end": 283,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 292,
      "end": 295,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/bash/shellAskOptions.tsx": [
    {
      "start": 10,
      "end": 12,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 15,
      "end": 25,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 29,
      "end": 34,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 37,
      "end": 37,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 61,
      "end": 68,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 76,
      "end": 99,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 106,
      "end": 113,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/browser/BrowserPermissionRequest.tsx": [
    {
      "start": 39,
      "end": 39,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 48,
      "end": 52,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 58,
      "end": 62,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 64,
      "end": 65,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 72,
      "end": 93,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 104,
      "end": 114,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 119,
      "end": 128,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 138,
      "end": 138,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 141,
      "end": 141,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/change-set/ChangeSetPermissionRequest.tsx": [
    {
      "start": 35,
      "end": 37,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 51,
      "end": 51,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 54,
      "end": 54,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 56,
      "end": 59,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 61,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 80,
      "end": 83,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 85,
      "end": 87,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 90,
      "end": 92,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 111,
      "end": 113,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 115,
      "end": 122,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 132,
      "end": 136,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 138,
      "end": 159,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 161,
      "end": 167,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 169,
      "end": 178,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 185,
      "end": 186,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 188,
      "end": 188,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/computer/ComputerPermissionRequest.tsx": [
    {
      "start": 49,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 64,
      "end": 66,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 78,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 99,
      "end": 105,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 107,
      "end": 113,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 115,
      "end": 118,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 120,
      "end": 128,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 156,
      "end": 163,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 165,
      "end": 166,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 181,
      "end": 181,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/file-dialog/FilePermissionDialog.tsx": [
    {
      "start": 37,
      "end": 40,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 89,
      "end": 89,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 99,
      "end": 100,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 104,
      "end": 110,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 112,
      "end": 112,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 116,
      "end": 116,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 121,
      "end": 121,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 136,
      "end": 140,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/file-dialog/permissionOptions.tsx": [
    {
      "start": 56,
      "end": 59,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 72,
      "end": 76,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 78,
      "end": 83,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 86,
      "end": 86,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 110,
      "end": 113,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 115,
      "end": 115,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 117,
      "end": 123,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 127,
      "end": 130,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 132,
      "end": 132,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 134,
      "end": 140,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 150,
      "end": 155,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 157,
      "end": 160,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 162,
      "end": 164,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 195,
      "end": 198,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 224,
      "end": 232,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 243,
      "end": 251,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/file-edit/FileEditPermissionRequest.tsx": [
    {
      "start": 39,
      "end": 44,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 52,
      "end": 55,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 57,
      "end": 66,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 68,
      "end": 68,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 71,
      "end": 76,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 78,
      "end": 84,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 86,
      "end": 86,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 89,
      "end": 103,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 105,
      "end": 106,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 108,
      "end": 108,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 113,
      "end": 113,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 116,
      "end": 116,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 119,
      "end": 124,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 126,
      "end": 133,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 177,
      "end": 177,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/file-write/FileWritePermissionRequest.tsx": [
    {
      "start": 31,
      "end": 31,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/file-write/WriteDiff.tsx": [
    {
      "start": 47,
      "end": 57,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 66,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 87,
      "end": 87,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 117,
      "end": 121,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 124,
      "end": 126,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/filesystem/FilesystemPermissionRequest.tsx": [
    {
      "start": 30,
      "end": 31,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 35,
      "end": 42,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 53,
      "end": 53,
      "kind": "unrenderable",
      "reason": "Defensive null fallback when tool has no renderToolUseMessage"
    }
  ],
  "src/permissions/cards/git/GitPermissionRequest.tsx": [
    {
      "start": 14,
      "end": 16,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 19,
      "end": 40,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 42,
      "end": 42,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 44,
      "end": 49,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 56,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/memory-rule/MemoryRulePermissionRequest.tsx": [
    {
      "start": 12,
      "end": 13,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 16,
      "end": 18,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 21,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 31,
      "end": 34,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 36,
      "end": 42,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/notebook-edit/NotebookEditDiff.tsx": [
    {
      "start": 60,
      "end": 60,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 83,
      "end": 89,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 100,
      "end": 103,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 115,
      "end": 119,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 123,
      "end": 123,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 127,
      "end": 127,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 129,
      "end": 129,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 154,
      "end": 169,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 171,
      "end": 171,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 179,
      "end": 183,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 186,
      "end": 188,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/notebook-edit/NotebookEditPermissionRequest.tsx": [
    {
      "start": 23,
      "end": 24,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 40,
      "end": 40,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 42,
      "end": 42,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/powershell/PowerShellPermissionRequest.tsx": [
    {
      "start": 50,
      "end": 50,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 66,
      "end": 66,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 81,
      "end": 86,
      "kind": "unrenderable",
      "reason": "Async useLoad prefix-resolver .then() callback (timing-dependent during static render unmount)",
      "asyncTiming": true
    },
    {
      "start": 92,
      "end": 93,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 119,
      "end": 125,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 127,
      "end": 130,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 132,
      "end": 137,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 139,
      "end": 149,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 151,
      "end": 153,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 161,
      "end": 161,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 183,
      "end": 188,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 192,
      "end": 194,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 203,
      "end": 206,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 232,
      "end": 232,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/powershell/powershellAskOptions.tsx": [
    {
      "start": 24,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 31,
      "end": 42,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 45,
      "end": 48,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 57,
      "end": 58,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/record-convention/RecordConventionPermissionRequest.tsx": [
    {
      "start": 61,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/sed-edit/SedEditPermissionRequest.tsx": [
    {
      "start": 22,
      "end": 26,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 28,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 31,
      "end": 45,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 47,
      "end": 49,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 51,
      "end": 55,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 57,
      "end": 68,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 70,
      "end": 71,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 73,
      "end": 74,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 77,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 87,
      "end": 90,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 93,
      "end": 103,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 105,
      "end": 109,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/shellAskParts.tsx": [
    {
      "start": 12,
      "end": 13,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 16,
      "end": 22,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 25,
      "end": 26,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 29,
      "end": 31,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 34,
      "end": 39,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 42,
      "end": 52,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 55,
      "end": 67,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 70,
      "end": 82,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 86,
      "end": 89,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 91,
      "end": 95,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 98,
      "end": 103,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 107,
      "end": 110,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 113,
      "end": 116,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 118,
      "end": 120,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 122,
      "end": 129,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 131,
      "end": 134,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 136,
      "end": 140,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 146,
      "end": 147,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 149,
      "end": 149,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 151,
      "end": 156,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 160,
      "end": 169,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 173,
      "end": 178,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 182,
      "end": 186,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 190,
      "end": 195,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 198,
      "end": 199,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/permissions/cards/skill/SkillPermissionRequest.tsx": [
    {
      "start": 32,
      "end": 33,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 39,
      "end": 39,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 64,
      "end": 70,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 72,
      "end": 72,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 84,
      "end": 121,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 126,
      "end": 128,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    }
  ],
  "src/permissions/cards/web-fetch/WebFetchPermissionRequest.tsx": [
    {
      "start": 16,
      "end": 23,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    },
    {
      "start": 59,
      "end": 85,
      "kind": "unrenderable",
      "reason": "Interactive keyboard/selection/allow-reject handler or hook effect callback"
    },
    {
      "start": 104,
      "end": 104,
      "kind": "unmigrated",
      "reason": "Permission-card JSX or alternate rule-scope/tool-input rendering branch not yet driven by static dump fixtures"
    }
  ],
  "src/screen/messages/AssistantToolUseMessage.tsx": [
    {
      "start": 46,
      "end": 49,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 51,
      "end": 51,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 54,
      "end": 57,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 63,
      "end": 69,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 71,
      "end": 73,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 75,
      "end": 82,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 85,
      "end": 106,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 111,
      "end": 112,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 114,
      "end": 122,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 125,
      "end": 126,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 132,
      "end": 136,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 138,
      "end": 142,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 146,
      "end": 148,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 150,
      "end": 157,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 195,
      "end": 196,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 212,
      "end": 212,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 228,
      "end": 240,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 246,
      "end": 248,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 258,
      "end": 262,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 272,
      "end": 274,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 281,
      "end": 282,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 284,
      "end": 284,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 294,
      "end": 294,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 301,
      "end": 303,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 306,
      "end": 307,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 315,
      "end": 319,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 326,
      "end": 330,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 340,
      "end": 340,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 348,
      "end": 348,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 351,
      "end": 351,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 365,
      "end": 369,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 378,
      "end": 380,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 393,
      "end": 395,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 399,
      "end": 401,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 406,
      "end": 409,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 414,
      "end": 418,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 421,
      "end": 426,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 429,
      "end": 432,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 454,
      "end": 456,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 459,
      "end": 459,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    }
  ],
  "src/screen/messages/collapsed-read-search/views.tsx": [
    {
      "start": 38,
      "end": 41,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 57,
      "end": 59,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 66,
      "end": 69,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 79,
      "end": 80,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 84,
      "end": 84,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 92,
      "end": 94,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 127,
      "end": 130,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 151,
      "end": 201,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    }
  ],
  "src/screen/messages/user-tool-result/UserToolErrorMessage.tsx": [
    {
      "start": 26,
      "end": 28,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 31,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 70,
      "end": 73,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 83,
      "end": 83,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    }
  ],
  "src/screen/messages/user-tool-result/UserToolRejectMessage.tsx": [
    {
      "start": 39,
      "end": 41,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 43,
      "end": 54,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 56,
      "end": 56,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    }
  ],
  "src/screen/messages/user-tool-result/UserToolSuccessMessage.tsx": [
    {
      "start": 23,
      "end": 25,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 27,
      "end": 44,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 46,
      "end": 46,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 78,
      "end": 91,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 107,
      "end": 107,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 127,
      "end": 129,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    }
  ],
  "src/screen/tasks/renderToolActivity.tsx": [
    {
      "start": 26,
      "end": 27,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 33,
      "end": 33,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    },
    {
      "start": 40,
      "end": 41,
      "kind": "unmigrated",
      "reason": "Screen wrapper rendering/formatting branch for alternate tool states not yet driven by static dump fixtures"
    }
  ],
  "src/screen/tool-views/kit/InlineChangeView.tsx": [
    {
      "start": 57,
      "end": 60,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 63,
      "end": 66,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 69,
      "end": 71,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 76,
      "end": 89,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 91,
      "end": 116,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 119,
      "end": 132,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 136,
      "end": 154,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 156,
      "end": 157,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 159,
      "end": 162,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 164,
      "end": 194,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    }
  ],
  "src/screen/tool-views/kit/bridgeToolRows.tsx": [
    {
      "start": 42,
      "end": 42,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: >12-line bridge trailer and bridge text helpers exercised when Godot/Blender migrate in Stage 1"
    },
    {
      "start": 48,
      "end": 53,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: >12-line bridge trailer and bridge text helpers exercised when Godot/Blender migrate in Stage 1"
    },
    {
      "start": 56,
      "end": 58,
      "kind": "unmigrated",
      "reason": "Stage-0 accepted shared-kit deferral: >12-line bridge trailer and bridge text helpers exercised when Godot/Blender migrate in Stage 1"
    }
  ],
  "src/screen/tool-views/mcp.tsx": [
    {
      "start": 138,
      "end": 138,
      "kind": "unrenderable",
      "reason": "Defensive fallback after SLACK_PERMALINK non-empty capture group ([A-Z0-9]+) — unreachable at runtime"
    }
  ],
  "src/tools/apollo-review/rows.tsx": [
    {
      "start": 40,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 65,
      "end": 69,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 98,
      "end": 99,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 101,
      "end": 101,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 105,
      "end": 106,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 108,
      "end": 108,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/aseprite/rows.tsx": [
    {
      "start": 24,
      "end": 24,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 27,
      "end": 30,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 33,
      "end": 34,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 37,
      "end": 38,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 63,
      "end": 63,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/ast-edit/rows.tsx": [
    {
      "start": 32,
      "end": 37,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 47,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 80,
      "end": 85,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 93,
      "end": 96,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 106,
      "end": 106,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 125,
      "end": 125,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/ast-search/rows.tsx": [
    {
      "start": 74,
      "end": 76,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/browser/rows.tsx": [
    {
      "start": 25,
      "end": 25,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 27,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 36,
      "end": 36,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 38,
      "end": 39,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 42,
      "end": 43,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 50,
      "end": 51,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 87,
      "end": 87,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/change-set/rows.tsx": [
    {
      "start": 22,
      "end": 24,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 26,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 54,
      "end": 54,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 73,
      "end": 73,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/computer/rows.tsx": [
    {
      "start": 18,
      "end": 19,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 31,
      "end": 76,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 110,
      "end": 110,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/crewmate/rows.tsx": [
    {
      "start": 77,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 82,
      "end": 82,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 120,
      "end": 122,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 136,
      "end": 136,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 215,
      "end": 217,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 221,
      "end": 222,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 224,
      "end": 226,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 229,
      "end": 230,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 232,
      "end": 239,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 242,
      "end": 242,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 245,
      "end": 246,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 248,
      "end": 250,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 252,
      "end": 254,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 257,
      "end": 259,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 261,
      "end": 262,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 285,
      "end": 285,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 299,
      "end": 311,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 321,
      "end": 324,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 329,
      "end": 329,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 340,
      "end": 343,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 399,
      "end": 399,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 418,
      "end": 418,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 430,
      "end": 430,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 445,
      "end": 445,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 498,
      "end": 500,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 594,
      "end": 598,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 635,
      "end": 635,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 640,
      "end": 640,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 677,
      "end": 686,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 690,
      "end": 692,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 694,
      "end": 700,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 725,
      "end": 728,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 735,
      "end": 738,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 742,
      "end": 742,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 754,
      "end": 755,
      "kind": "unrenderable",
      "reason": "Defensive catch guard around getToolUseSummary()"
    },
    {
      "start": 780,
      "end": 780,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 809,
      "end": 809,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 813,
      "end": 815,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 817,
      "end": 817,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 824,
      "end": 824,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 833,
      "end": 833,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/cron/rows.tsx": [
    {
      "start": 28,
      "end": 28,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 43,
      "end": 45,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 48,
      "end": 50,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 91,
      "end": 94,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 99,
      "end": 102,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/debug/rows.tsx": [
    {
      "start": 25,
      "end": 25,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 28,
      "end": 29,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 32,
      "end": 32,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 35,
      "end": 35,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 38,
      "end": 38,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 41,
      "end": 41,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 78,
      "end": 78,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/edit/rows.tsx": [
    {
      "start": 90,
      "end": 90,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/eval/rows.tsx": [
    {
      "start": 34,
      "end": 36,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 72,
      "end": 121,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 168,
      "end": 170,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 174,
      "end": 176,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/exit-worktree/rows.tsx": [
    {
      "start": 18,
      "end": 24,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/git/rows.tsx": [
    {
      "start": 27,
      "end": 28,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 74,
      "end": 74,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/inspect/rows.tsx": [
    {
      "start": 47,
      "end": 47,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/journal/rows.tsx": [
    {
      "start": 15,
      "end": 15,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/journey/rows.tsx": [
    {
      "start": 55,
      "end": 55,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/launch/rows.tsx": [
    {
      "start": 54,
      "end": 54,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/list-mcp-resources/rows.tsx": [
    {
      "start": 25,
      "end": 28,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/lsp/rows.tsx": [
    {
      "start": 79,
      "end": 79,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 86,
      "end": 90,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 93,
      "end": 102,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 126,
      "end": 126,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 140,
      "end": 140,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 145,
      "end": 156,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 158,
      "end": 160,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 162,
      "end": 168,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 171,
      "end": 171,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 182,
      "end": 182,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 216,
      "end": 216,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/memory/rows.tsx": [
    {
      "start": 43,
      "end": 45,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 52,
      "end": 54,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 92,
      "end": 95,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 109,
      "end": 115,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 124,
      "end": 125,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 127,
      "end": 136,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/notebook-edit/rows.tsx": [
    {
      "start": 71,
      "end": 75,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 84,
      "end": 84,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 91,
      "end": 94,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/powershell/rows.tsx": [
    {
      "start": 61,
      "end": 61,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 79,
      "end": 81,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 83,
      "end": 84,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 88,
      "end": 90,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 92,
      "end": 93,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/read-mcp-resource/rows.tsx": [
    {
      "start": 25,
      "end": 28,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/read/rows.tsx": [
    {
      "start": 33,
      "end": 38,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 106,
      "end": 111,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/record-convention/rows.tsx": [
    {
      "start": 25,
      "end": 25,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/resume-crewmate/rows.tsx": [
    {
      "start": 18,
      "end": 24,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/service/rows.tsx": [
    {
      "start": 57,
      "end": 57,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/shell/rows.tsx": [
    {
      "start": 43,
      "end": 47,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 119,
      "end": 127,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 129,
      "end": 140,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/skill/rows.tsx": [
    {
      "start": 75,
      "end": 75,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 126,
      "end": 126,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/structure/rows.tsx": [
    {
      "start": 58,
      "end": 58,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 77,
      "end": 77,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/task-stop/rows.tsx": [
    {
      "start": 43,
      "end": 43,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/test/rows.tsx": [
    {
      "start": 33,
      "end": 36,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 64,
      "end": 69,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 78,
      "end": 78,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/transaction/rows.tsx": [
    {
      "start": 66,
      "end": 66,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/web-search/rows.tsx": [
    {
      "start": 28,
      "end": 31,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 33,
      "end": 37,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 40,
      "end": 40,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 48,
      "end": 48,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 61,
      "end": 62,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 67,
      "end": 67,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 87,
      "end": 93,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ],
  "src/tools/write/rows.tsx": [
    {
      "start": 105,
      "end": 108,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 121,
      "end": 123,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 138,
      "end": 138,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 158,
      "end": 169,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 221,
      "end": 222,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 226,
      "end": 234,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 240,
      "end": 241,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 248,
      "end": 251,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    },
    {
      "start": 255,
      "end": 264,
      "kind": "unmigrated",
      "reason": "Unmigrated Stage-1 tool rows branch; cleared when this family batch opens"
    }
  ]
}
