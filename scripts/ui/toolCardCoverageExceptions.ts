export type CoverageExceptionRange = {
  readonly start: number
  readonly end: number
  readonly reason: string
}

export const TOOL_CARD_COVERAGE_EXCEPTIONS: Readonly<Record<string, readonly CoverageExceptionRange[]>> = {
  "src/engine/user-input/BashModeProgress.tsx": [
    {
      "start": 43,
      "end": 43,
      "reason": "Stage-1 registered bashToolView progress dispatch activates once Bash migrates"
    }
  ],
  "src/permissions/cards/ConsentBodyText.tsx": [
    {
      "start": 37,
      "end": 39,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/FallbackPermissionRequest.tsx": [
    {
      "start": 28,
      "end": 29,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 32,
      "end": 32,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 88,
      "end": 109,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/MediaPermissionRequest.tsx": [
    {
      "start": 13,
      "end": 28,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionDecisionDebugInfo.tsx": [
    {
      "start": 19,
      "end": 21,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 26,
      "end": 31,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 33,
      "end": 34,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 38,
      "end": 41,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 43,
      "end": 43,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 47,
      "end": 50,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 52,
      "end": 52,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 55,
      "end": 64,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 68,
      "end": 70,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 75,
      "end": 76,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 78,
      "end": 84,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 86,
      "end": 104,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 106,
      "end": 110,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 112,
      "end": 117,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 119,
      "end": 143,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 145,
      "end": 146,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 149,
      "end": 153,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 158,
      "end": 160,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 165,
      "end": 171,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 173,
      "end": 176,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 178,
      "end": 179,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 181,
      "end": 196,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 198,
      "end": 210,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 212,
      "end": 227,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionDialog.tsx": [
    {
      "start": 47,
      "end": 50,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 55,
      "end": 57,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 86,
      "end": 88,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionExplanation.tsx": [
    {
      "start": 55,
      "end": 65,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 67,
      "end": 67,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 75,
      "end": 94,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 111,
      "end": 115,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 120,
      "end": 121,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 124,
      "end": 125,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 128,
      "end": 136,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionPrompt.tsx": [
    {
      "start": 49,
      "end": 54,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 56,
      "end": 58,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 61,
      "end": 62,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 70,
      "end": 70,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 73,
      "end": 73,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 77,
      "end": 83,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 91,
      "end": 92,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 121,
      "end": 129,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionRequest.tsx": [
    {
      "start": 106,
      "end": 108,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 113,
      "end": 115,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 118,
      "end": 128,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 132,
      "end": 138,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 141,
      "end": 141,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 143,
      "end": 146,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 148,
      "end": 165,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 173,
      "end": 176,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 206,
      "end": 206,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionRequestTitle.tsx": [
    {
      "start": 32,
      "end": 32,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/PermissionRuleExplanation.tsx": [
    {
      "start": 21,
      "end": 34,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 36,
      "end": 43,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 45,
      "end": 49,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 62,
      "end": 79,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 83,
      "end": 99,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 102,
      "end": 122,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 126,
      "end": 135,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 138,
      "end": 152,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 156,
      "end": 157,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/RemotePathSubtitle.tsx": [
    {
      "start": 4,
      "end": 16,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 18,
      "end": 18,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/apollo-review/ApolloReviewPermissionRequest.tsx": [
    {
      "start": 74,
      "end": 86,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 88,
      "end": 93,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 96,
      "end": 99,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 113,
      "end": 115,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/PreviewBox.tsx": [
    {
      "start": 29,
      "end": 32,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 34,
      "end": 37,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 41,
      "end": 43,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 46,
      "end": 52,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 54,
      "end": 56,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 58,
      "end": 61,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 63,
      "end": 67,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 69,
      "end": 75,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 77,
      "end": 79,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 81,
      "end": 83,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 85,
      "end": 86,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 88,
      "end": 97,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 101,
      "end": 114,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 116,
      "end": 119,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/PreviewQuestionView.tsx": [
    {
      "start": 53,
      "end": 69,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 71,
      "end": 73,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 75,
      "end": 78,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 80,
      "end": 83,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 85,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 88,
      "end": 92,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 94,
      "end": 99,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 102,
      "end": 105,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 107,
      "end": 108,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 110,
      "end": 130,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 132,
      "end": 144,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 146,
      "end": 150,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 152,
      "end": 154,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 156,
      "end": 161,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 163,
      "end": 168,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 170,
      "end": 171,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 173,
      "end": 180,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 182,
      "end": 186,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 188,
      "end": 188,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 190,
      "end": 195,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 197,
      "end": 201,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 203,
      "end": 204,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 206,
      "end": 216,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 218,
      "end": 221,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 223,
      "end": 226,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 228,
      "end": 245,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 247,
      "end": 260,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 262,
      "end": 262,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 264,
      "end": 271,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 274,
      "end": 284,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 286,
      "end": 302,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 305,
      "end": 312,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 322,
      "end": 334,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 336,
      "end": 339,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 341,
      "end": 342,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 346,
      "end": 355,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 367,
      "end": 388,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 390,
      "end": 390,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 392,
      "end": 392,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 394,
      "end": 394,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 398,
      "end": 400,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 415,
      "end": 415,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 417,
      "end": 428,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 430,
      "end": 430,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 433,
      "end": 436,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 438,
      "end": 438,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 441,
      "end": 444,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 447,
      "end": 452,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 454,
      "end": 454,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 457,
      "end": 461,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 464,
      "end": 467,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 470,
      "end": 473,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 476,
      "end": 480,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/QuestionNavigationBar.tsx": [
    {
      "start": 26,
      "end": 26,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 31,
      "end": 37,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 59,
      "end": 59,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 71,
      "end": 71,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 77,
      "end": 81,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 83,
      "end": 83,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 85,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/QuestionPermissionRequest.tsx": [
    {
      "start": 47,
      "end": 50,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 53,
      "end": 55,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 61,
      "end": 61,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 105,
      "end": 109,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 119,
      "end": 122,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 124,
      "end": 127,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 130,
      "end": 135,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 137,
      "end": 143,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 145,
      "end": 154,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 157,
      "end": 161,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 171,
      "end": 181,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 186,
      "end": 189,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 191,
      "end": 194,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 196,
      "end": 198,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 200,
      "end": 200,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 203,
      "end": 211,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 213,
      "end": 216,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 218,
      "end": 234,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 237,
      "end": 247,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 284,
      "end": 284,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 290,
      "end": 290,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 307,
      "end": 308,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 315,
      "end": 317,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 321,
      "end": 325,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 327,
      "end": 328,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 337,
      "end": 340,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 346,
      "end": 351,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 353,
      "end": 353,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 357,
      "end": 359,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 363,
      "end": 366,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 368,
      "end": 374,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 378,
      "end": 385,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 391,
      "end": 395,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 401,
      "end": 403,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 409,
      "end": 415,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 417,
      "end": 426,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 432,
      "end": 433,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 437,
      "end": 439,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 449,
      "end": 461,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 490,
      "end": 492,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 494,
      "end": 499,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/QuestionView.tsx": [
    {
      "start": 77,
      "end": 79,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 81,
      "end": 81,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 83,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 90,
      "end": 90,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 93,
      "end": 93,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 144,
      "end": 149,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 158,
      "end": 158,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 160,
      "end": 160,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 163,
      "end": 163,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 170,
      "end": 175,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 177,
      "end": 179,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 186,
      "end": 191,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 193,
      "end": 193,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 199,
      "end": 209,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 211,
      "end": 216,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 223,
      "end": 223,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 231,
      "end": 233,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 276,
      "end": 288,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 290,
      "end": 295,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 298,
      "end": 305,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 307,
      "end": 315,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 317,
      "end": 322,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 339,
      "end": 344,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 349,
      "end": 351,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/SubmitQuestionsView.tsx": [
    {
      "start": 29,
      "end": 39,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 41,
      "end": 62,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 64,
      "end": 78,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 80,
      "end": 96,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 99,
      "end": 104,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/askUserQuestionParts.tsx": [
    {
      "start": 29,
      "end": 47,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 49,
      "end": 54,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 56,
      "end": 58,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 115,
      "end": 115,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 138,
      "end": 142,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 144,
      "end": 156,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/ask-user-question/previewQuestionBody.tsx": [
    {
      "start": 30,
      "end": 45,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 47,
      "end": 50,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 52,
      "end": 58,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 60,
      "end": 79,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 81,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 87,
      "end": 101,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/bash/ShellPermissionRequest.tsx": [
    {
      "start": 43,
      "end": 48,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 51,
      "end": 51,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 61,
      "end": 62,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 66,
      "end": 66,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 89,
      "end": 91,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 136,
      "end": 136,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 150,
      "end": 151,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 159,
      "end": 160,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 166,
      "end": 169,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 200,
      "end": 206,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 208,
      "end": 211,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 213,
      "end": 227,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 229,
      "end": 230,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 232,
      "end": 234,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 246,
      "end": 246,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 271,
      "end": 276,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 281,
      "end": 283,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 292,
      "end": 295,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/bash/shellAskOptions.tsx": [
    {
      "start": 10,
      "end": 12,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 15,
      "end": 25,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 29,
      "end": 34,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 37,
      "end": 37,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 61,
      "end": 68,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 76,
      "end": 99,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 106,
      "end": 113,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/browser/BrowserPermissionRequest.tsx": [
    {
      "start": 39,
      "end": 39,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 48,
      "end": 52,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 58,
      "end": 62,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 64,
      "end": 65,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 72,
      "end": 93,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 104,
      "end": 114,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 119,
      "end": 128,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 138,
      "end": 138,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 141,
      "end": 141,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/change-set/ChangeSetPermissionRequest.tsx": [
    {
      "start": 35,
      "end": 37,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 51,
      "end": 51,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 54,
      "end": 54,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 56,
      "end": 59,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 61,
      "end": 61,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 80,
      "end": 83,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 85,
      "end": 87,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 90,
      "end": 92,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 111,
      "end": 113,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 115,
      "end": 122,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 132,
      "end": 136,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 138,
      "end": 159,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 161,
      "end": 167,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 169,
      "end": 178,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 185,
      "end": 186,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 188,
      "end": 188,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/computer/ComputerPermissionRequest.tsx": [
    {
      "start": 49,
      "end": 50,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 64,
      "end": 66,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 78,
      "end": 79,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 99,
      "end": 105,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 107,
      "end": 113,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 115,
      "end": 118,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 120,
      "end": 128,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 156,
      "end": 163,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 165,
      "end": 166,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 181,
      "end": 181,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/file-dialog/FilePermissionDialog.tsx": [
    {
      "start": 37,
      "end": 40,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 89,
      "end": 89,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 99,
      "end": 100,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 104,
      "end": 110,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 112,
      "end": 112,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 116,
      "end": 116,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 121,
      "end": 121,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 136,
      "end": 140,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/file-dialog/permissionOptions.tsx": [
    {
      "start": 56,
      "end": 59,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 72,
      "end": 76,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 78,
      "end": 83,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 86,
      "end": 86,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 110,
      "end": 113,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 115,
      "end": 115,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 117,
      "end": 123,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 127,
      "end": 130,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 132,
      "end": 132,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 134,
      "end": 140,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 150,
      "end": 155,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 157,
      "end": 160,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 162,
      "end": 164,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 176,
      "end": 176,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 195,
      "end": 198,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 224,
      "end": 232,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 243,
      "end": 251,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/file-edit/FileEditPermissionRequest.tsx": [
    {
      "start": 39,
      "end": 44,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 52,
      "end": 55,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 57,
      "end": 66,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 68,
      "end": 68,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 71,
      "end": 76,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 78,
      "end": 84,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 86,
      "end": 86,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 89,
      "end": 103,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 105,
      "end": 106,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 108,
      "end": 108,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 113,
      "end": 113,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 116,
      "end": 116,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 119,
      "end": 124,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 126,
      "end": 133,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 177,
      "end": 177,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/file-write/FileWritePermissionRequest.tsx": [
    {
      "start": 31,
      "end": 31,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/file-write/WriteDiff.tsx": [
    {
      "start": 47,
      "end": 57,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 66,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 87,
      "end": 87,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 117,
      "end": 121,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 124,
      "end": 126,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/filesystem/FilesystemPermissionRequest.tsx": [
    {
      "start": 30,
      "end": 31,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 35,
      "end": 42,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 53,
      "end": 53,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 63,
      "end": 63,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/git/GitPermissionRequest.tsx": [
    {
      "start": 14,
      "end": 16,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 19,
      "end": 40,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 42,
      "end": 42,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 44,
      "end": 49,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 56,
      "end": 61,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/memory-rule/MemoryRulePermissionRequest.tsx": [
    {
      "start": 12,
      "end": 13,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 16,
      "end": 18,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 21,
      "end": 29,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 31,
      "end": 34,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 36,
      "end": 42,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/notebook-edit/NotebookEditDiff.tsx": [
    {
      "start": 60,
      "end": 60,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 83,
      "end": 89,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 100,
      "end": 103,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 115,
      "end": 119,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 123,
      "end": 123,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 127,
      "end": 127,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 129,
      "end": 129,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 154,
      "end": 169,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 171,
      "end": 171,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 179,
      "end": 183,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 186,
      "end": 188,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/notebook-edit/NotebookEditPermissionRequest.tsx": [
    {
      "start": 23,
      "end": 24,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 40,
      "end": 40,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 42,
      "end": 42,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/powershell/PowerShellPermissionRequest.tsx": [
    {
      "start": 50,
      "end": 50,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 66,
      "end": 66,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 84,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 92,
      "end": 93,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 119,
      "end": 125,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 127,
      "end": 130,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 132,
      "end": 137,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 139,
      "end": 149,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 151,
      "end": 153,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 161,
      "end": 161,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 183,
      "end": 188,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 192,
      "end": 194,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 203,
      "end": 206,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 232,
      "end": 232,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/powershell/powershellAskOptions.tsx": [
    {
      "start": 24,
      "end": 29,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 31,
      "end": 42,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 45,
      "end": 48,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 57,
      "end": 58,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/record-convention/RecordConventionPermissionRequest.tsx": [
    {
      "start": 61,
      "end": 61,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/sed-edit/SedEditPermissionRequest.tsx": [
    {
      "start": 22,
      "end": 26,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 28,
      "end": 29,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 31,
      "end": 45,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 47,
      "end": 49,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 51,
      "end": 55,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 57,
      "end": 68,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 70,
      "end": 71,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 73,
      "end": 74,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 77,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 87,
      "end": 90,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 93,
      "end": 103,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 105,
      "end": 109,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/shellAskParts.tsx": [
    {
      "start": 12,
      "end": 13,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 16,
      "end": 22,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 25,
      "end": 26,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 29,
      "end": 31,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 34,
      "end": 39,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 42,
      "end": 52,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 55,
      "end": 67,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 70,
      "end": 82,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 86,
      "end": 89,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 91,
      "end": 95,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 98,
      "end": 103,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 107,
      "end": 110,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 113,
      "end": 116,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 118,
      "end": 120,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 122,
      "end": 129,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 131,
      "end": 134,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 136,
      "end": 140,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 146,
      "end": 147,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 149,
      "end": 149,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 151,
      "end": 156,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 160,
      "end": 169,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 173,
      "end": 178,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 182,
      "end": 186,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 190,
      "end": 195,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 198,
      "end": 199,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/skill/SkillPermissionRequest.tsx": [
    {
      "start": 32,
      "end": 33,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 39,
      "end": 39,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 64,
      "end": 70,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 72,
      "end": 72,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 84,
      "end": 121,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 126,
      "end": 128,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/permissions/cards/web-fetch/WebFetchPermissionRequest.tsx": [
    {
      "start": 16,
      "end": 23,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 59,
      "end": 85,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    },
    {
      "start": 104,
      "end": 104,
      "reason": "Interactive permission-card selection/keyboard/decision handlers and alternate rule-scope UI states not driven by static frame render"
    }
  ],
  "src/screen/messages/AssistantToolUseMessage.tsx": [
    {
      "start": 46,
      "end": 49,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 51,
      "end": 51,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 54,
      "end": 57,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 63,
      "end": 69,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 71,
      "end": 73,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 75,
      "end": 82,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 85,
      "end": 106,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 111,
      "end": 112,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 114,
      "end": 122,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 125,
      "end": 126,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 132,
      "end": 136,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 138,
      "end": 142,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 146,
      "end": 148,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 150,
      "end": 157,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 195,
      "end": 196,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 212,
      "end": 212,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 228,
      "end": 240,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 246,
      "end": 248,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 258,
      "end": 262,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 272,
      "end": 274,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 281,
      "end": 282,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 284,
      "end": 284,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 294,
      "end": 294,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 301,
      "end": 303,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 306,
      "end": 307,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 315,
      "end": 319,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 326,
      "end": 330,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 340,
      "end": 340,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 348,
      "end": 348,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 351,
      "end": 351,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 365,
      "end": 369,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 378,
      "end": 380,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 393,
      "end": 395,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 399,
      "end": 401,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 406,
      "end": 409,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 414,
      "end": 418,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 421,
      "end": 426,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 429,
      "end": 432,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 454,
      "end": 456,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 459,
      "end": 459,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    }
  ],
  "src/screen/messages/collapsed-read-search/views.tsx": [
    {
      "start": 38,
      "end": 41,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 57,
      "end": 59,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 66,
      "end": 69,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 79,
      "end": 80,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 84,
      "end": 84,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 92,
      "end": 94,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 127,
      "end": 130,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 151,
      "end": 201,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    }
  ],
  "src/screen/messages/user-tool-result/UserToolErrorMessage.tsx": [
    {
      "start": 26,
      "end": 28,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 31,
      "end": 50,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 70,
      "end": 73,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 83,
      "end": 83,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    }
  ],
  "src/screen/messages/user-tool-result/UserToolRejectMessage.tsx": [
    {
      "start": 39,
      "end": 41,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 43,
      "end": 54,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 56,
      "end": 56,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    }
  ],
  "src/screen/messages/user-tool-result/UserToolSuccessMessage.tsx": [
    {
      "start": 23,
      "end": 25,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 27,
      "end": 44,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 46,
      "end": 46,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 78,
      "end": 91,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 107,
      "end": 107,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 127,
      "end": 129,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    }
  ],
  "src/screen/tasks/renderToolActivity.tsx": [
    {
      "start": 26,
      "end": 27,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 33,
      "end": 33,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    },
    {
      "start": 40,
      "end": 41,
      "reason": "Screen wrapper runtime/interactive/error-boundary branches (hooks, selection highlight, transcript scrolling, absent-tool fallback)"
    }
  ],
  "src/screen/tool-views/kit/FallbackToolUseErrorMessage.tsx": [
    {
      "start": 21,
      "end": 33,
      "reason": "Array-block ToolResultBlockParam error content branch (covered when array tool_result errors are rendered)"
    },
    {
      "start": 41,
      "end": 41,
      "reason": "Null/empty error content fallback guard"
    },
    {
      "start": 63,
      "end": 68,
      "reason": "Structured denial-text banner branch (covered by permission denial runtime flows)"
    },
    {
      "start": 87,
      "end": 90,
      "reason": "Overflow hidden-lines count badge when error exceeds classifier line budget"
    }
  ],
  "src/screen/tool-views/kit/InlineChangeView.tsx": [
    {
      "start": 57,
      "end": 60,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 63,
      "end": 66,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 69,
      "end": 71,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 76,
      "end": 89,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 91,
      "end": 116,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 119,
      "end": 132,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 136,
      "end": 154,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 156,
      "end": 157,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 159,
      "end": 162,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    },
    {
      "start": 164,
      "end": 194,
      "reason": "InlineChangeView full diff/plan rendering exercised when ChangeSet/AstEdit migrate in Stage 1"
    }
  ],
  "src/screen/tool-views/kit/MessageResponse.tsx": [
    {
      "start": 20,
      "end": 20,
      "reason": "Defensive primitive-child wrap branch when non-element child passed"
    }
  ],
  "src/screen/tool-views/kit/bridgeToolRows.tsx": [
    {
      "start": 42,
      "end": 42,
      "reason": "Bridge result >12-line collapsed truncation trailer"
    },
    {
      "start": 48,
      "end": 53,
      "reason": "Bridge text summary/format helpers used by tool call execution, not JSX rendering"
    },
    {
      "start": 56,
      "end": 58,
      "reason": "Bridge text summary/format helpers used by tool call execution, not JSX rendering"
    }
  ],
  "src/screen/tool-views/mcp.tsx": [
    {
      "start": 66,
      "end": 66,
      "reason": "MCP progress without total but with custom progressMessage"
    },
    {
      "start": 112,
      "end": 118,
      "reason": "MCP image content-block placeholder"
    },
    {
      "start": 138,
      "end": 138,
      "reason": "Slack channel fallback when input specifies channel field"
    },
    {
      "start": 181,
      "end": 184,
      "reason": "MCP array-block empty/non-text output branches"
    },
    {
      "start": 194,
      "end": 194,
      "reason": "MCP array-block empty/non-text output branches"
    },
    {
      "start": 220,
      "end": 221,
      "reason": "MCP isResultTruncated helper checked via toolViewParity"
    }
  ],
  "src/tools/apollo-review/rows.tsx": [
    {
      "start": 40,
      "end": 50,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 65,
      "end": 69,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 98,
      "end": 99,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 101,
      "end": 101,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 105,
      "end": 106,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 108,
      "end": 108,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/aseprite/rows.tsx": [
    {
      "start": 24,
      "end": 24,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 27,
      "end": 30,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 33,
      "end": 34,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 37,
      "end": 38,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 63,
      "end": 63,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/ast-edit/rows.tsx": [
    {
      "start": 32,
      "end": 37,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 47,
      "end": 61,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 80,
      "end": 85,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 93,
      "end": 96,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 106,
      "end": 106,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 125,
      "end": 125,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/ast-search/rows.tsx": [
    {
      "start": 74,
      "end": 76,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/browser/rows.tsx": [
    {
      "start": 25,
      "end": 25,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 27,
      "end": 29,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 36,
      "end": 36,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 38,
      "end": 39,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 42,
      "end": 43,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 50,
      "end": 51,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 87,
      "end": 87,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/change-set/rows.tsx": [
    {
      "start": 22,
      "end": 24,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 26,
      "end": 29,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 54,
      "end": 54,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 73,
      "end": 73,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/computer/rows.tsx": [
    {
      "start": 18,
      "end": 19,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 31,
      "end": 76,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 110,
      "end": 110,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/crewmate/rows.tsx": [
    {
      "start": 77,
      "end": 79,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 82,
      "end": 82,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 120,
      "end": 122,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 136,
      "end": 136,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 215,
      "end": 217,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 221,
      "end": 222,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 224,
      "end": 226,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 229,
      "end": 230,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 232,
      "end": 239,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 242,
      "end": 242,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 245,
      "end": 246,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 248,
      "end": 250,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 252,
      "end": 254,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 257,
      "end": 259,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 261,
      "end": 262,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 285,
      "end": 285,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 299,
      "end": 311,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 321,
      "end": 324,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 329,
      "end": 329,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 340,
      "end": 343,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 399,
      "end": 399,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 418,
      "end": 418,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 430,
      "end": 430,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 445,
      "end": 445,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 498,
      "end": 500,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 594,
      "end": 598,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 635,
      "end": 635,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 640,
      "end": 640,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 677,
      "end": 686,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 690,
      "end": 692,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 694,
      "end": 700,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 725,
      "end": 728,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 735,
      "end": 738,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 742,
      "end": 742,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 754,
      "end": 755,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 780,
      "end": 780,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 809,
      "end": 809,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 813,
      "end": 815,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 817,
      "end": 817,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 824,
      "end": 824,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 833,
      "end": 833,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/cron/rows.tsx": [
    {
      "start": 28,
      "end": 28,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 43,
      "end": 45,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 48,
      "end": 50,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 91,
      "end": 94,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 99,
      "end": 102,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/debug/rows.tsx": [
    {
      "start": 25,
      "end": 25,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 28,
      "end": 29,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 32,
      "end": 32,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 35,
      "end": 35,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 38,
      "end": 38,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 41,
      "end": 41,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 78,
      "end": 78,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/edit/rows.tsx": [
    {
      "start": 90,
      "end": 90,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/eval/rows.tsx": [
    {
      "start": 34,
      "end": 36,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 72,
      "end": 121,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 168,
      "end": 170,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 174,
      "end": 176,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/exit-worktree/rows.tsx": [
    {
      "start": 18,
      "end": 24,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/git/rows.tsx": [
    {
      "start": 27,
      "end": 28,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 74,
      "end": 74,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/inspect/rows.tsx": [
    {
      "start": 47,
      "end": 47,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/journal/rows.tsx": [
    {
      "start": 15,
      "end": 15,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/journey/rows.tsx": [
    {
      "start": 55,
      "end": 55,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/launch/rows.tsx": [
    {
      "start": 54,
      "end": 54,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/list-mcp-resources/rows.tsx": [
    {
      "start": 25,
      "end": 28,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/lsp/rows.tsx": [
    {
      "start": 79,
      "end": 79,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 86,
      "end": 90,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 93,
      "end": 102,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 126,
      "end": 126,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 140,
      "end": 140,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 145,
      "end": 156,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 158,
      "end": 160,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 162,
      "end": 168,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 171,
      "end": 171,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 182,
      "end": 182,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 216,
      "end": 216,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/memory/rows.tsx": [
    {
      "start": 43,
      "end": 45,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 52,
      "end": 54,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 92,
      "end": 95,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 109,
      "end": 115,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 124,
      "end": 125,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 127,
      "end": 136,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/notebook-edit/rows.tsx": [
    {
      "start": 71,
      "end": 75,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 84,
      "end": 84,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 91,
      "end": 94,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/powershell/rows.tsx": [
    {
      "start": 61,
      "end": 61,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 79,
      "end": 81,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 83,
      "end": 84,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 88,
      "end": 90,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 92,
      "end": 93,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/read-mcp-resource/rows.tsx": [
    {
      "start": 25,
      "end": 28,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/read/rows.tsx": [
    {
      "start": 33,
      "end": 38,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 106,
      "end": 111,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/record-convention/rows.tsx": [
    {
      "start": 25,
      "end": 25,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/resume-crewmate/rows.tsx": [
    {
      "start": 18,
      "end": 24,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/service/rows.tsx": [
    {
      "start": 57,
      "end": 57,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/shell/rows.tsx": [
    {
      "start": 43,
      "end": 47,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 119,
      "end": 127,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 129,
      "end": 140,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/skill/rows.tsx": [
    {
      "start": 75,
      "end": 75,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 126,
      "end": 126,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/structure/rows.tsx": [
    {
      "start": 58,
      "end": 58,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 77,
      "end": 77,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/task-stop/rows.tsx": [
    {
      "start": 43,
      "end": 43,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/test/rows.tsx": [
    {
      "start": 33,
      "end": 36,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 64,
      "end": 69,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 78,
      "end": 78,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/transaction/rows.tsx": [
    {
      "start": 66,
      "end": 66,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/web-search/rows.tsx": [
    {
      "start": 28,
      "end": 31,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 33,
      "end": 37,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 40,
      "end": 40,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 48,
      "end": 48,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 61,
      "end": 62,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 67,
      "end": 67,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 87,
      "end": 93,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ],
  "src/tools/write/rows.tsx": [
    {
      "start": 105,
      "end": 108,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 121,
      "end": 123,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 138,
      "end": 138,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 158,
      "end": 169,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 221,
      "end": 222,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 226,
      "end": 234,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 240,
      "end": 241,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 248,
      "end": 251,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    },
    {
      "start": 255,
      "end": 264,
      "reason": "Unmigrated Stage-1 tool rows branches (rare flags, interactive/streaming edge states, or optional error/diff variants); tightened per family in Stage 1"
    }
  ]
}
