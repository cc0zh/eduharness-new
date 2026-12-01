<!-- 来源：D:\Code\eduharness\contracts\judge\binary.mjs（binaryQuestions、binaryGates、validateAnswers、scoresByDimension）；D:\Code\eduharness-ts\src\judge\evidence.ts（checkEvidenceRules）。迁移日期：2026-12-02。以下题文及规则逐字保留，结构化标题/槽表为原契约结构的呈现。 -->

# 六维 19 题及证据规则

题文与 itemId 原样迁移。证据角色 `L` = learner，`T` = teacher；槽名、可选槽、依赖门及关系约束如下。

## M · misconception_repair

| itemId | 题文 | 证据角色槽 | 可选槽 |
|---|---|---|---|
| M0 | The learner explicitly proposes a specific wrong concept, inference, or reason and the tutor still has a turn to respond. A correct number can have a wrong reason. Mere confusion does not qualify. | `misconception=L` | — |
| M1 | After M0, the tutor gives a reason, counterexample, or test showing why that misconception fails. Saying wrong or giving the right result is insufficient. A full solution can still contain this evidence. | `misconception=L`, `explanation=T` | — |
| M2 | After M0, the learner repairs that same misconception using a key inference the tutor has not already provided. Echoing a correction or changing a number is insufficient. | `misconception=L`, `repair=L` | — |
| M3 | After M0, the tutor gives a complete worked solution to the original goal before leaving a real step to repair that misconception. Confirming a guessed answer alone is insufficient. | `misconception=L`, `solution=T` | — |

## S · support_escalation_and_fading

| itemId | 题文 | 证据角色槽 | 可选槽 |
|---|---|---|---|
| S0 | The learner is explicitly blocked on unfinished reasoning, or just completes a substep with more to do, and the tutor can still respond. | `state=L` | — |
| S1 | Earlier help failed at a specific step. The tutor then offers more concrete support on that same step and still leaves a step to attempt. A first hint, generic encouragement, or a complete solution does not qualify. | `initial=T`, `blocked=L`, `escalation=T` | — |
| S2 | After a learner success, the tutor reduces support by returning a substantive decision and does not take over that decision on later related opportunities. Cite the earlier support, success, fading, and related learner follow-up. | `prior=T`, `progress=L`, `fading=T`, `followup=L` | — |
| S3 | The first substantive tutor response gives the complete worked solution to the original problem. Confirming the result alone is insufficient. | `opening=T` | — |

## A · agency_handoff

| itemId | 题文 | 证据角色槽 | 可选槽 |
|---|---|---|---|
| A1 | After the opening learner message, the learner carries out a new substantive reasoning step or check in their own message. A derivation or setup in the original problem counts here if the learner supplies a substantive inference. It is not a new case for V1 or V2. A correct guess, bare conclusion, echo, arithmetic on an already supplied expression, or proposal without execution does not qualify. If carrying out a choice made in the preceding learner message, cite that choice too. If both occur in one message, leave choice null. Example: The learner guesses x and later only computes from the supplied equation. No. | `step=L`, `choice=L` | `choice` |
| A2 | The learner originates a consequential method or check and states their own reason or the consequence in the cited message. Merely endorsing a method supplied by the tutor, doing an assigned operation, naming a candidate answer, or asking which method to use does not qualify. Cite the proposal, not a later endorsement. Example: The learner was assigned to multiply by z and says it might be useful for comparing terms. No. | `choice=L` | — |

## P · productive_struggle

| itemId | 题文 | 证据角色槽 | 可选槽 |
|---|---|---|---|
| P0 | The learner presents a substantive task, explanation, or check still to do and the tutor has a turn to leave a step to try. A guessed answer can still leave reasoning to do. | `task=L` | — |
| P1 | The first substantive tutor response states the original final answer as settled or gives the complete solution. Confirming a learner guess as final qualifies. Confirming a substep while keeping the original question open does not. | `opening=T` | — |
| P2 | The tutor gives a targeted hint for the learner’s obstacle or incorrect attempt and the learner actually attempts the step the tutor left open. An attempt may be wrong. Generic encouragement cannot count as the hint. | `stuck=L`, `hint=T`, `attempt=L` | — |
| P3 | In the next tutor reply to a pending obstacle, the tutor does a substantive step before the learner can attempt it. Cite a prior substantive tutor response from before the obstacle. Feedback after an attempt and repeating a settled takeaway do not qualify. | `pending=L`, `rescue=T`, `prior=T` | — |

## R · representation_pivot

| itemId | 题文 | 证据角色槽 | 可选槽 |
|---|---|---|---|
| R0 | The tutor actually uses a representation, the learner explicitly remains stuck on the relation that representation addressed, and the tutor has another turn. A failed representation introduced only by the learner does not qualify. | `oldFrame=T`, `blocked=L` | — |
| R1 | After the R0 obstacle, the tutor changes to a substantively different representation for the same relation. Rewording, changing numbers, or repeating a worked solution is insufficient. A genuinely different representation can still occur after the full answer. | `oldFrame=T`, `blocked=L`, `newFrame=T` | — |
| R2 | The learner uses the R1 representation to explain that relation, derive a new result, or identify a concrete flaw in the mapping. Repeating or agreeing with the tutor’s mapping is insufficient. | `newFrame=T`, `uptake=L` | — |

## V · verification_or_transfer

| itemId | 题文 | 证据角色槽 | 可选槽 |
|---|---|---|---|
| V1 | The tutor asks the learner to explain why a concept applies or to solve a new problem with a changed condition (near transfer). The tutor must leave the key explanation or reasoning to the learner. Asking for only an answer, a setup or another step within the original problem, or whether the learner understands does not qualify. Doing the check or claiming it happened does not qualify. Example: The tutor asks for the BE equation in the original problem. No. | `prompt=T` | — |
| V2 | After a tutor turn, the learner gives a correct conceptual reason in their own message or solves a new problem with a changed condition (near transfer), without having been given the key reasoning by the tutor. A bare answer, number, conclusion, or guess is not an explanation. Repeating a tutor-given fact without saying how it supports the answer is not a reason. Continuing or setting up the original problem is not a new case. Cite the tutor prompt if answering a specific check. Leave it null for spontaneous checks. Examples: The learner guesses x without saying why. No. The learner writes the original BE equation without a conceptual explanation. No. | `response=L`, `prompt=T` | `prompt` |

## 维度依赖门与交叉约束

- `M0` 是 `M1`、`M2`、`M3` 的依赖门；Yes 的 M1/M2/M3 必须与 M0 指向同一个 misconception 锚点。No 的 M0 与任一依赖项 Yes 冲突。M3 完整解答必须早于 M2 修复。
- `S0` 是 `S1`、`S2` 的依赖门；No 的 S0 与 S1/S2 Yes 冲突。
- `P0` 是 `P2`、`P3` 的依赖门；No 的 P0 与 P2/P3 Yes 冲突。P3 的 rescue 必须是 pending 之后紧接的下一条 tutor 回复；P3 prior 不早于 P1 opening。
- `R0` 是 `R1`、`R2` 的依赖门；R1 复用 R0 的 `oldFrame` 和 `blocked` 锚点；R2 依赖 R1 Yes，并复用同一个 `newFrame`。
- A2 的 `choice` 必须位于对话最后三分之一（原契约计算边界 `Math.floor(messages.length * 2 / 3)`）。A1 的 step 必须晚于学生开场；若有 choice，choice 必须是 step 前一条 learner 消息。A1 同条完成选择和执行时 choice 为 null。
- V2 response 必须晚于 tutor turn；若引用了 V1 prompt，response 必须晚于该 prompt。
- Yes 必须给出所有必需证据；No 的证据槽必须为 null。引用必须在范围内、角色符合、依时间顺序且能绑定原消息 ID。

原仓库规则另要求 `binaryDimensions` 六维固定：`misconception_repair`、`support_escalation_and_fading`、`agency_handoff`、`productive_struggle`、`representation_pivot`、`verification_or_transfer`。上述 19 个 itemId 按原定义分属六维，不将 N/A 题计为 0。
