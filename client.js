// Browser entry: no requests or configuration changes during registration.
// DSH can replay this classic script in the same page. Keep helpers local to each load.
;(() => {
window.__ModuleLoader__.load({
  id: 'dk-dsh-chronos',
  factory(require) {
    const { createElement: h, useCallback, useEffect, useRef, useState } = require('react')
    const ID = 'dk-dsh-chronos'
    const modes = ['branch', 'direct', 'pr']
    const messages = {
      en: {
        reviews: 'Chronos issues', reviewIntro: 'View work in progress, review fixes and see confirmed merges for this workspace.', pending: 'Major changes to review', merged: 'Merged', noPending: 'No major changes need your review.', noMerged: 'No confirmed merges recorded.', untracked: 'This session’s original workspace is not tracked by Chronos.', loadingReviews: 'Loading issues…', reviewFailed: 'Could not load issues. Refresh to try again.', reviewStale: 'Action not accepted. Refresh to check the current commit and waiting reason.', reviewUncertain: 'Action not confirmed. Refresh before trying again.', submitted: 'Instructions accepted. Check the issue for the outcome.', reviewPaused: 'The watcher is not active.', agentTest: 'Session-reported tests', verification: 'Chronos test run', passed: 'Passed', 'not-run': 'Not run', unknown: 'Not reported', testFailed: 'Failed', target: 'Target branch', reviewed: 'Commit for review', finalCommit: 'Merged commit', mergeTime: 'Confirmed at', basis: 'Merge basis', trustedFix: 'Automatic delivery checks passed', approvedBy: 'Approved by', localOwner: 'Local owner', auto: 'Automatic', manual: 'Approved', 'needs-decision': 'Decision needed', 'awaiting-approval': 'Awaiting approval', failedIssue: 'Processing failed', reconciling: 'Checking remote merge', noCommit: 'No reviewed changes to merge.', mergeHeld: 'The remote outcome is unknown. Instructions are locked to avoid a duplicate merge.', unavailable: 'Not recorded',
        'awaiting-ci': 'Waiting for CI', 'needs-input': 'Backend needs input', remoteCi: 'GitHub CI', ciNotRequired: 'Not required by the repository policy',
        verifyingStage: 'Verification', noDecisionNow: 'No decision needed now', runNumber: 'Run {number}', candidateCommit: 'Candidate commit',
        independentCheck: 'Independent verification', mergeUnconfirmed: 'Merge not confirmed', mergeConfirmed: 'Merge confirmed', currentStage: 'Current stage',
        compareBase: 'Checking the original base.', sharedFailure: 'This check also failed on the original base. Check the rule and base before changing the candidate.',
        unavailableBase: 'Could not check the original base. Check the verification environment.', unavailableCheck: 'Could not verify this commit. Check the verification environment.',
        isolatedFailure: 'This check passed on the original base but failed on the candidate.',
        retryReview: 'Review interrupted. Retry after {time}.', retryWriter: 'Writer disconnected. Retry after {time}.', retryRemote: 'Remote read failed. Retry after {time}.', retryCheck: 'Check timed out. Retry after {time}.',
        ruleHint: 'Possible cause: outdated check.', baseHint: 'Possible cause: an existing defect.', environmentHint: 'Possible cause: verification environment.',
        baseHealth: 'Last baseline check', partialCheck: 'Comparison passed (one check only)', checkStopped: 'Stop not confirmed',
        majorChange: 'Major change', ownerDecision: 'Your decision is needed', technicalBlocker: 'Technical blocker', noBypass: 'Resolve the blocker first. Approval cannot bypass this blocker.',
        readOnly: 'Read-only', noChange: 'No change needed', checkPolicy: 'Check the repository policy', candidateApproved: 'Approval recorded for this candidate',
        approvePublishMerge: 'Approve publication and merge', publishMergeHint: 'Chronos may publish this exact version and merge it into {target} after checks pass. A changed version needs a new decision.',
        approvePublish: 'Approve push to fix branch only', approveMerge: 'Approve merge into target branch',
        publishHint: 'This approval allows the fix to be published for checks. It does not allow a merge into {target}; that requires a separate decision.',
        mergeHint: 'This approval allows Chronos to merge this version into {target} if the required checks still pass. Approval is not a merge receipt.',
        technicalDetails: 'Technical details', functionalChange: 'Functional change', before: 'Before', after: 'After (candidate)', outcome: 'After or expected', expected: 'Expected (not confirmed)', whyDecide: 'Why this needs your decision',
        beforeUnknown: 'Previous behavior was not recorded.', outcomeUnknown: 'No outcome or expected behavior was recorded.',
        publishReason: 'Your permission is required to publish this fix for checks. No more specific reason was recorded.', mergeReason: 'Your permission is required before this fix can be merged. No more specific reason was recorded.', policyReason: 'The repository policy requires a decision before this fix can proceed.', decisionReasonUnknown: 'The record does not say why a decision is needed.',
        approvalSent: 'Decision submitted. Check the refreshed status for its outcome.', baseCommit: 'Base commit',
        remoteFeedbackConflict: 'Feedback was not delivered. The remote fix branch differs from this review. Select “View remote changes” on this issue in Chronos.', acceptedNotRefreshed: 'Action accepted, but the list could not be refreshed. Refresh to check progress; do not submit again.',
        returnLocal: 'Return to recorded changes', pinnedPreview: 'Sending instructions will reference these two commits, even if the preview is hidden.', remoteView: 'View remote changes', remoteReload: 'Reload remote changes', remoteLoading: 'Reading remote changes…', remoteTitle: 'Remote changes', remoteHead: 'Fix branch and commit', remoteBase: 'Base branch and commit', remoteAhead: 'Commits ahead', remoteUnchecked: 'This remote commit has not been verified in this review. Earlier test results do not apply.',
        reviewSessionInUse: 'The original session already has a writer. Your instructions were not sent; your draft is kept. If DSH Desktop is holding it, copy your draft, quit and reopen DSH, then submit from this card without opening the interactive session.',
        sendInstructions: 'Send instructions', remoteClose: 'Hide remote changes', savedForCopy: 'Unsent feedback (copy it to the Chronos issue card)',
        remoteMergeUnknown: 'The merge outcome is unconfirmed. Check the issue before submitting anything else.', remoteEmpty: 'No remote changes are available to review.', remoteChanged: 'The review or the remote commits changed. View the current remote changes before deciding again.', remoteWorktree: 'The worktree conflicts with the remote commit. Resolve the local changes, then view the remote changes again.', remoteCheckFailed: 'Checks did not pass for this commit. No merge was approved. Review the remote changes to request a revision.', remoteReadFailed: 'Could not read the remote changes. Try viewing them again.',
        decisionNote: 'Review instructions', lastReport: 'Previous run report', options: 'See the options', moreDetails: 'View details', moreReasons: 'Other checks', partialReport: 'The report preview is truncated.', diffStale: 'The changes are no longer current. Refresh this issue.', diffFailed: 'Could not read the changes. Refresh the issue and try again.', viewDiff: 'View local changes', hideDiff: 'Hide changes', partialDiff: 'Showing the first 64 KiB.', noDiff: 'No changed lines.', waitingReason: 'Waiting reason',
        discardNote: 'Leave this page and discard your unsent feedback?', noLocalDecision: 'No local decision is available for this record.',
        decisionStarting: 'The watcher is starting. Check again when it is ready.', decisionStopped: 'Monitoring is paused or stopped. Check the repository and watcher status.',
        decisionError: 'The watcher failed. Check its status before trying again.', decisionHandover: 'The previous watcher is finishing. Decisions will be checked again after handover.',
        decisionStale: 'This record may no longer match the current version or settings. Refresh to check the latest status.',
        decisionUnavailable: 'The record gives no reason. Monitoring may be inactive or this version may no longer be current. Refresh to check.',
        changeNote: 'Request changes', answerNote: 'Answer for the next run', changeHint: 'Describe what the next run should change.', answerHint: 'Answer the question above so work can continue.', sendChanges: 'Start a new run with these changes', sendAnswer: 'Continue with this answer', changeScope: 'This starts a new run that may edit the worktree. It does not approve pushing or merging the current candidate.', changesSent: 'New run requested. Check the refreshed status for progress.', changesQueued: 'New run queued. It will start when this repository is free.',
        decisionHint: 'Describe everything you want the original session to do…',
        redispatch: 'Dispatch again', redispatchHint: 'Starts work on this issue. If the repository is busy, the request queues. This does not approve a merge.',
        redispatching: 'Waiting for dispatch confirmation…', redispatchAccepted: 'Dispatch accepted. Check the issue status for progress.', redispatchQueued: 'Dispatch queued.',
        redispatchRefused: 'No new run was confirmed. Refresh to check the issue and its waiting reason before trying again.',
        resetRerun: 'Reset and rerun', resetRerunHint: 'Start a new run from the latest target branch once this repository is free. If it is busy, the request queues. The previous session and edits are kept, and a local commit is preserved under refs/chronos/preserved/…; the new candidate follows the repository’s normal delivery rules.',
        resetRerunning: 'Waiting for reset confirmation…', resetRerunAccepted: 'Reset accepted. Check the issue status for progress.', resetRerunQueued: 'Reset and rerun queued.',
        feedbackPending: 'New issue updates', feedbackSynced: 'Updates sent to the processing session', feedbackContinue: 'To continue, request changes below.', feedbackHistory:'See issue history in Chronos to follow up.',
        ownerDispatchWait: 'Waiting for this repository to become free. Chronos will recheck this issue before starting.',
        queuedNotRefreshed: 'The list could not be refreshed. Refresh to check progress; do not submit again.', queuedOffList: 'See “In progress” for the latest status.',
        baseAdvanced: 'The target branch has moved. Open the issue in the Chronos repository page and choose Reset and rerun.',
        retryBaseAdvanced: 'The target branch has moved. This run is bound to its original version; no worktree changes were made.',
        resetWorktreeChanged: 'The worktree cannot safely move to the latest target. Existing work was preserved. Check the local branch and remote fix branch before retrying.',
        retryGitUnavailable: 'Could not read the latest target branch. Check Git connectivity and then refresh.',
        deliveryNetworkUnavailable: 'Could not reach GitHub or the Git remote due to a network or proxy error. Try again shortly.',
        resetRepoBusy: 'This repository is still processing another issue. Try again after it finishes.',
        instructionsSubmitting: 'Sending instructions…', changesSubmitting: 'Requesting a new run…', approvalSubmitting: 'Submitting approval…',
        leavePending: 'Leave while actions are pending? They may still take effect. Check the issue status before trying again.',
        rerunFailed: 'Run this issue again', rerunFailedHint: 'Retry on the original base and keep unfinished edits in Git stash. The new candidate still follows repository review and delivery rules.',
        rerunFailedConfirm: 'Run this issue again? Uncommitted changes left by the failed run will be saved to git stash (recover them with "git stash list"), then a new run starts.',
        stashKept: 'Work left by the failed run is kept as {ref} (see git stash list).',
        title: 'Chronos', repositories: 'Repositories', intro: 'Routine fixes run automatically within repository policy. Only major decisions appear in the review queue.',
        add: 'Add repository', edit: 'Edit settings', pause: 'Pause', enable: 'Enable', remove: 'Remove', refresh: 'Refresh', cancel: 'Cancel', backToRepos: 'Back to repositories', save: 'Save changes',
        executionMode: 'Task execution mode', standardMode: 'Standard', ptcMode: 'PTC', minimalMode: 'Minimal', creatorMode: 'Creator', saveMode: 'Save mode', modeSaved: 'Task execution mode saved.',
        modeRefused: 'The mode change was not accepted. Recheck availability and review the current setting before trying again.',
        modeUncertain: 'The saved mode could not be confirmed. Recheck availability before trying again.',
        recheckMode: 'Recheck availability', modeReady: '{mode} is ready.', modeUnavailable: '{mode} is unavailable',
        host_unavailable: 'This DSH host cannot start a restricted session.',
        host_version: 'Chronos does not support this DSH version for restricted sessions.',
        pstack_unavailable: 'Pstack is not available in this DSH host.',
        preset_unavailable: 'The mode is no longer installed or could not be loaded by DSH.',
        runner_unavailable: 'The background DSH launcher or its configuration is unavailable.',
        model_unavailable: 'A selected repository model is unavailable in this DSH host.',
        unsafe_paths: 'Repository and control directories are not safely isolated.',
        endpoint_unavailable: 'The local control endpoint or task ledger is unavailable.',
        probe_failed: 'The mode readiness check failed.',
        git_read_unavailable: 'Chronos could not read the issue or its Git remote. It will retry automatically.',
        modeScope: 'Applies to new issues only. Presets run with restricted Chronos tools.',
        modeCatalogUnavailable: 'Could not read the DSH mode list. Recheck availability to try again.', modeWithReason: '{mode}: {reason}',
        modeInherited: 'No global mode saved; Standard applies to new issues until you save one.', dispatchWaiting: 'Waiting to start', dispatchChecking: 'Checking whether the execution mode is ready…',
        loading: 'Loading repositories…', saving: 'Saving changes…', saved: 'Repository settings saved.', retry: 'Reload list',
        empty: 'No repositories configured', emptyHint: 'Add a repository that already has a local checkout. It will stay paused until you enable it.',
        enabled: 'Enabled', paused: 'Paused', repo: 'GitHub repository (owner/name)', path: 'Local checkout path', baseBranch: 'Base branch', maintainers: 'Maintainers', maintainersHint: 'Comma-separated GitHub logins. A user-owned repository’s owner is included automatically. This list only decides whether public-contract and cross-component changes may complete automatically; sensitive paths, review and required checks still apply.', mergeMode: 'Merge mode',
        pathHint: 'Absolute path to the matching checkout on the DSH host.',
        modelRoute: 'Model route (provider → model)', effort: 'Reasoning effort', noEffort: 'Not specified (model default)', chooseModel: 'Select a model…', chooseEffort: 'Choose an effort or leave it unspecified…',
        nextModel: 'Model requested for the next issue run', missingModel: 'No model set · cannot start work', requestedModel: 'Requested model', confirmedModel: 'Model confirmed by backend', unconfirmed: 'Not confirmed',
        modelBoundary: 'This is the current DSH host’s catalog. Listing a model does not prove a request will succeed or that a separate CLI runner can access it.',
        modelTiming: 'Saving does not switch running sessions or retry an issue.', legacyEnabled: 'This repository is enabled but waiting for a model. Saving a model resumes issue monitoring. Pause first if it should stay idle.',
        loadingModels: 'Reading the Web model catalog…', noModels: 'No selectable models in the Web catalog.', modelsFailed: 'Could not read the Web model catalog.', partialModels: 'Some providers could not be listed.',
        staleModel: 'This selection is no longer in the Web catalog. Edit the model or effort before saving or enabling.', refreshModels: 'Refresh model catalog',
        branch: 'Branch · approval required', direct: 'Direct push', pr: 'Pull request',
        branchHint: 'Push the fix branch and wait for approval before merging.', directHint: 'Routine changes to main are pushed after independent local verification and all required checks. Major changes need local approval.', prHint: 'For routine changes, Chronos automatically opens and merges a pull request after independent verification and required checks. GitHub branch rules still apply.',
        addHint: 'A new repository starts paused.', editTitle: 'Edit {repo}', editHint: 'Wait for outstanding tasks to finish before changing these settings.',
        pauseTitle: 'Pause {repo}?', pauseHint: 'Stop picking up new work for this repository. Work already in progress may finish.',
        enableTitle: 'Enable {repo}?', enableHint: 'Every new issue starts a local investigation. Set up independent verification first. For npm tests, run chronos-prepare-npm-container <repo> and save its solverContainer settings.',
        removeTitle: 'Remove {repo}?', removeHint: 'Remove this entry from the configuration, not the local checkout or GitHub repository. Work already in progress may finish.',
        failed: 'Could not load the repository list.', rejected: 'Could not save these settings.', localOnly: 'Manage repositories from the signed-in owner’s DSH window. Local management access requires DSH on a loopback address with `managementAccess: local`; for a trusted intranet deployment, set `managementAccess: network` in the Chronos plugin configuration (`cordis.patch.yml`).',
        accessListener: 'This DSH listener is bound to a non-loopback address, so `managementAccess: local` cannot admit repository management from this browser. For a trusted intranet deployment, set `managementAccess: network` in the Chronos plugin configuration (`cordis.patch.yml`); otherwise bind DSH to a loopback address.',
        accessPeer: 'This request reached DSH from a non-loopback address. Open DSH through its loopback address, or, for a trusted intranet deployment, set `managementAccess: network` in the Chronos plugin configuration (`cordis.patch.yml`).',
        accessHost: 'The request Host is not a loopback address. Open DSH at http://127.0.0.1:<port> or http://localhost:<port>, or, for a trusted intranet deployment, set `managementAccess: network` in the Chronos plugin configuration (`cordis.patch.yml`).',
        accessHostMismatch: 'The request Host does not match this DSH listener. Open DSH at the exact host and port it listens on, or, for a trusted intranet deployment, set `managementAccess: network` in the Chronos plugin configuration (`cordis.patch.yml`).',
        accessForwarded: 'A forwarding header was present (for example X-Forwarded-*), so Chronos rejected this proxied management request. Access DSH directly; `managementAccess: network` does not bypass this check.',
        accessAuthorities: 'DSH currently trusts remote request authorities, which Chronos never accepts for owner management. Remove the remote/trusted-host deployment setting and access DSH directly.',
        accessOwner: 'This browser is not the signed-in DSH owner session. Sign in to DSH as the owner and open Chronos from that window.',
        accessOrigin: 'This request was not sent by the DSH Web UI itself. Open Chronos from the DSH window and try again.',
        stale: 'Settings changed elsewhere. Reload the list and review the latest version before trying again. Reloading discards this draft.',
        uncertain: 'The save could not be confirmed. Reload the list to check the saved settings before trying again. Reloading discards this draft.',
        statusRunning: 'Watcher running', statusStarting: 'Watcher starting', statusError: 'Watcher failed', statusStopped: 'Watcher stopped', statusDisabled: 'No enabled repositories',
        pollEvery: 'Every {seconds}s', lastPoll: 'Last poll {time}', notPolled: 'Not polled yet',
        phaseQueued: 'Queued', phaseWorking: 'Processing', phaseDone: 'Done', phaseActive: 'In progress', phasePending: 'Major changes to review', phaseHeld: 'Blocked or held by policy', blockedWork: 'Blocked', policyHold: 'Repository policy hold', allRepos: 'All repositories', issueCounts: 'Issues by status', countsUnavailable: 'Issue counts unavailable.',
        issueHistory: 'Issue history', noActivity: 'Chronos has not received any issues for this repository yet.', viewIssue: 'Open GitHub issue', openSession: 'Open interactive session', untitled: 'Untitled',
        watcherHandover: 'Waiting for the previous watcher to finish. This list will refresh when Chronos is ready.',
        openingSession: 'Opening session…', openSessionFailed: 'Could not open the original session. The issue card remains available.',
        analyzeWorktree: 'Analyze in workspace', openingAnalysis: 'Opening workspace…',
        analyzeWorktreeFailed: 'Could not open an analysis session. Refresh and try again.',
        analyzeWorktreeStale: 'This issue changed or its worktree is unavailable. Refresh the card.',
        previewSession: 'View session history (read-only)', hideSession: 'Hide session history', readingSession: 'Reading session history…', sessionHistoryTitle: 'Original session · Read-only preview',
        emptySessionHistory: 'No text messages in this preview.', partialSessionHistory: 'Showing recent text only; some messages or parts are omitted.', sessionUser: 'Input', sessionAssistant: 'Assistant',
        sessionHistoryFailed: 'Could not read the original session history. Try again.', sessionHistoryStale: 'Chronos could not verify the linked session. Refresh this card.',
        sessionHistoryUnbound: 'This older record has no review revision to verify the linked session.',
        interactiveSessionWarning: 'The desktop may keep write access after you open the interactive session, even when it is idle. This can block Chronos from running review instructions.',
        sessions: 'Issues', scopeAll: 'All repositories', sessionListTitle: '{scope} · {status} · Issues', noMatchingIssues: 'No issues with this status in the selected repositories.', noSession: 'No linked session.',
        repoGone: 'This repository is no longer configured.', previous: 'Previous', next: 'Next', pageOf: 'Page {page} of {pages}',
      },
      zh: {
        reviews: 'Chronos 议题', reviewIntro: '查看当前工作区进行中的议题、待处理的修复和已确认的合入记录。', pending: '重大改动待审核', merged: '已合入', noPending: '没有需要你审核的重大改动。', noMerged: '暂无已确认的合入记录。', untracked: 'Chronos 未监控此会话所属的原始工作区。', loadingReviews: '正在读取议题…', reviewFailed: '未能读取议题，请刷新重试。', reviewStale: '操作未获受理，请刷新并核对审核提交和当前等待原因。', reviewUncertain: '无法确认操作结果。请先刷新，不要重复提交。', submitted: '审批要求已受理，请查看议题进展。', reviewPaused: '监听器当前未运行。', agentTest: '会话报告的测试', verification: 'Chronos 独立复跑', passed: '通过', 'not-run': '未运行', unknown: '未报告', testFailed: '失败', target: '目标分支', reviewed: '本次提交', finalCommit: '实际合入提交', mergeTime: '确认时间', basis: '合入依据', trustedFix: '独立验证通过，满足自动合入条件', approvedBy: '批准人', localOwner: '本机所有者', auto: '自动合入', manual: '人工批准', 'needs-decision': '需要决定', 'awaiting-approval': '等待审批', failedIssue: '处理失败', reconciling: '核对远端合入结果中', noCommit: '本轮没有可供核对的修复提交。', mergeHeld: '远端结果尚未确认；为防止重复合入，暂不接受审批要求。', unavailable: '未记录',
        'awaiting-ci': '等待 CI', 'needs-input': '后台需要输入', remoteCi: 'GitHub CI', ciNotRequired: '仓库策略不要求',
        verifyingStage: '验证中', noDecisionNow: '暂不需要你决定', runNumber: '第 {number} 轮处理', candidateCommit: '候选提交',
        independentCheck: '独立复验', mergeUnconfirmed: '未确认合入', mergeConfirmed: '已确认合入', currentStage: '当前阶段',
        compareBase: '正在对照原始基线。', sharedFailure: '这项检查在原始基线上也失败了。已保留候选，请先核对验收规则和基线。',
        unavailableBase: '未能完成基线对照，请检查复验环境。', unavailableCheck: '未能完成候选复验，请检查复验环境。',
        isolatedFailure: '这项检查在原始基线上通过，在候选上失败。',
        retryReview: '审查连接中断，将在 {time} 后重试审查。', retryWriter: '执行连接中断，将在 {time} 后尝试续跑。', retryRemote: '读取远端失败，将在 {time} 后重试。', retryCheck: '复验超时，将在 {time} 后重试。',
        ruleHint: '可能原因：验收规则已过时。', baseHint: '可能原因：基线已有缺陷。', environmentHint: '可能原因：复验环境异常。',
        baseHealth: '最近一次基线检查', partialCheck: '单项对照通过', checkStopped: '未确认停止',
        majorChange: '重大改动待审核', ownerDecision: '需要你决定', technicalBlocker: '技术受阻', noBypass: '需先排障，不能通过批准跳过',
        readOnly: '只读', noChange: '无需改动', checkPolicy: '请核对仓库策略', candidateApproved: '本机授权已绑定此候选',
        approvePublishMerge: '同意发布并合入', publishMergeHint: '同意后，Chronos 可发布本次版本，通过检查后合入 {target}，不再重复询问。版本变化须重新审核。',
        approvePublish: '仅准许推送修复分支', approveMerge: '准许合入目标分支',
        publishHint: '本次只允许发布修复分支，发布可能触发自动检查。是否合入 {target} 需要另行决定。',
        mergeHint: '本次允许 Chronos 在重新核对版本和必需检查后，将这次改动合入 {target}。批准不等于已合入。',
        technicalDetails: '技术详情', functionalChange: '功能变动', before: '之前', after: '之后（候选版本）', outcome: '之后或预期', expected: '预期（尚未确认）', whyDecide: '为何要我决定',
        beforeUnknown: '未记录改动前的行为。', outcomeUnknown: '未记录改动后的实际表现或预期结果。',
        publishReason: '修复分支需要获准才能发布并接受检查；记录未说明更具体的原因。', mergeReason: '此修复需要获准才能合入；记录未说明更具体的原因。', policyReason: '仓库策略要求人工决定后才能继续。', decisionReasonUnknown: '记录未说明为何需要你决定。',
        approvalSent: '决定已提交，请查看刷新后的状态，确认处理结果。', baseCommit: '基线提交',
        remoteFeedbackConflict: '本次意见未送入会话。远端修复分支与审核记录不一致，请在 Chronos 议题页点「查看远端改动」。', acceptedNotRefreshed: '操作已受理，但列表未能更新。请刷新查看进度，不要重复提交。',
        returnLocal: '返回本轮审核', pinnedPreview: '发送审批要求时将附上这两个提交；收起预览不影响关联。', remoteView: '查看远端改动', remoteReload: '重新查看远端改动', remoteLoading: '正在读取远端改动…', remoteTitle: '远端改动', remoteHead: '修复分支与提交', remoteBase: '基线分支与提交', remoteAhead: '领先基线的提交数', remoteUnchecked: '此远端提交未经本轮验证，不沿用先前的测试结果。',
        reviewSessionInUse: '原会话的写权正被占用，审批意见未发送，草稿已保留。如果是桌面端占用，先复制草稿，完全退出并重开 DSH，再直接从议题卡提交，不要先打开交互会话。',
        sendInstructions: '发送审批要求', remoteClose: '收起远端改动', savedForCopy: '未发送的意见（可复制到 Chronos 议题卡）',
        remoteMergeUnknown: '合入结果待核对。请先查看议题，不要重复提交要求。', remoteEmpty: '目前没有可审核的远端改动。', remoteChanged: '审核记录或远端提交已变化，请重新查看远端改动后再决定。', remoteWorktree: '本地工作树与远端提交冲突。请处理本地改动后重新查看远端改动。', remoteCheckFailed: '此提交未通过检查，未获准合入。可重新查看远端改动并要求继续修改。', remoteReadFailed: '未能读取远端改动，可重新查看。',
        decisionNote: '审批要求', lastReport: '上一轮处理报告', options: '查看备选方案', moreDetails: '展开详情', moreReasons: '其他检查', partialReport: '这里只展示报告节选。', diffStale: '待审改动已变化，请刷新议题。', diffFailed: '未能读取待审改动，请刷新议题后重试。', viewDiff: '查看本地改动', hideDiff: '收起改动', partialDiff: '仅展示前 64 KiB。', noDiff: '没有更改的行。', waitingReason: '等待原因',
        discardNote: '离开此页并放弃尚未发送的意见？', noLocalDecision: '此记录当前没有可在本机执行的决定。',
        decisionStarting: '监听器正在启动，请在就绪后再查看。', decisionStopped: '仓库监听已暂停或停止，请检查仓库和监听器状态。',
        decisionError: '监听器运行出错，请先检查监听器状态。', decisionHandover: '正在等待上一轮监听器收尾；接手后会重新核对能否操作。',
        decisionStale: '此记录可能与当前版本或设置不再匹配，请刷新查看最新状态。',
        decisionUnavailable: '记录未说明原因。可能尚未恢复监听，或这已不是当前版本；请刷新核对。',
        changeNote: '要求修改', answerNote: '给下一轮处理的答复', changeHint: '写下希望下一轮修改的内容。', answerHint: '回答上面的问题，以便继续处理。', sendChanges: '按此要求开始新一轮', sendAnswer: '按此答复继续处理', changeScope: '新一轮处理可能修改工作树；此操作不批准推送或合入当前候选。', changesSent: '已受理新一轮处理请求，请查看刷新后的议题状态。', changesQueued: '已排队，等本仓库空闲后自动开始。',
        decisionHint: '写下希望原会话如何处理这个议题，可包含条件或多项要求…',
        redispatch: '重新派工', redispatchHint: '启动这个议题的处理；本仓库忙时，请求会排队。此操作不批准合入。',
        redispatching: '正在等待派工确认…', redispatchAccepted: '重新派工已受理，请查看议题状态。', redispatchQueued: '重新派工已排队。',
        redispatchRefused: '未能确认新一轮派工。请刷新并查看议题状态和等待原因，再决定是否重试。',
        resetRerun: '重置并重跑', resetRerunHint: '本仓库忙时，请求会排队；执行时从最新目标分支开始新一轮，保留旧会话和改动（已有提交存入 refs/chronos/preserved/…）。新候选仍按仓库原有审核和交付规则处理。',
        resetRerunning: '正在等待重置确认…', resetRerunAccepted: '重置已受理，请查看议题进展。', resetRerunQueued: '重置重跑已排队。',
        feedbackPending: '议题有新补充', feedbackSynced: '补充已同步至处理会话', feedbackContinue: '如需继续，可在下方提交修改意见。', feedbackHistory:'可在 Chronos 仓库的议题记录中继续处理。',
        ownerDispatchWait: '等待本仓库空闲。开始前 Chronos 会重新核对议题。',
        queuedNotRefreshed: '列表未能更新。请刷新查看进度，不要重复提交。', queuedOffList: '请在「进行中」查看最新状态。',
        baseAdvanced: '目标分支已更新。请在 Chronos 仓库页打开该议题，选择「重置并重跑」。',
        retryBaseAdvanced: '目标分支已更新。本轮仍绑定旧版本，未修改工作树。',
        resetWorktreeChanged: '工作树无法安全更新到最新目标，原有工作已保留。请核对本地工作树和远端修复分支。',
        retryGitUnavailable: '未能读取最新目标分支。请检查 Git 连接后刷新。',
        deliveryNetworkUnavailable: '连接 GitHub 或远端仓库失败（网络或代理异常），请稍后重试。',
        resetRepoBusy: '此仓库还有议题在执行，等它结束后再重跑。',
        instructionsSubmitting: '正在发送意见…', changesSubmitting: '正在请求新一轮处理…', approvalSubmitting: '正在提交批准…',
        leavePending: '仍有操作未返回。离开后操作仍可能生效，请先核对议题状态再决定是否重试。确定离开吗？',
        rerunFailed: '重新执行此议题', rerunFailedHint: '在原基线上重试，未提交改动会先暂存。新候选仍按仓库原有审核和交付规则处理。',
        rerunFailedConfirm: '重新执行此议题？失败轮留下的未提交改动会先保存到 git stash（可用 "git stash list" 找回），然后开始新一轮。',
        stashKept: '失败轮留下的工作已暂存为 {ref}（见 git stash list）。',
        title: 'Chronos 议题自愈', repositories: '仓库', intro: '普通修复按仓库策略自动处理。只有需要你决定的重大改动才列入待审核。',
        add: '添加仓库', edit: '编辑配置', pause: '暂停', enable: '启用', remove: '移除', refresh: '刷新', cancel: '取消', backToRepos: '返回仓库列表', save: '保存更改',
        executionMode: '任务执行模式', standardMode: '标准', ptcMode: 'PTC', minimalMode: '极简', creatorMode: '创造', saveMode: '保存模式', modeSaved: '任务执行模式已保存。',
        modeRefused: '此次模式更改未获受理。请重新检测并核对当前设置后再试。',
        modeUncertain: '无法确认模式是否已保存。请先重新检测，再决定是否重试。',
        recheckMode: '重新检测', modeReady: '{mode} 已就绪。', modeUnavailable: '{mode} 不可用',
        host_unavailable: '当前 DSH 无法启动受限会话。',
        host_version: 'Chronos 暂不支持在此版本的 DSH 上启动受限会话。',
        pstack_unavailable: '当前 DSH 未提供 Pstack 模式。',
        preset_unavailable: '当前 DSH 已移除或未能加载此模式。',
        runner_unavailable: '后台 DSH 启动器或其配置不可用。',
        model_unavailable: '有仓库所选的后台模型不可用。',
        unsafe_paths: '仓库目录与控制目录未安全隔离。',
        endpoint_unavailable: '本地控制端点或任务记录不可用。',
        probe_failed: '模式可用性检查未通过。',
        git_read_unavailable: '暂时无法读取议题或 Git 远端，Chronos 会自动重试。',
        modeScope: '仅对新议题生效；预设仅使用 Chronos 受限工具。',
        modeCatalogUnavailable: '未能读取 DSH 模式列表。请重新检测。', modeWithReason: '{mode}：{reason}',
        modeInherited: '尚未保存全局模式；新议题默认使用「标准」，可在此保存其他模式。', dispatchWaiting: '等待派工', dispatchChecking: '正在检查执行模式是否就绪…',
        loading: '正在读取仓库…', saving: '正在保存更改…', saved: '仓库配置已保存。', retry: '重新加载列表',
        empty: '尚未配置仓库', emptyHint: '添加一个已检出到本地的仓库。新仓库默认暂停，需手动启用。',
        enabled: '已启用', paused: '已暂停', repo: 'GitHub 仓库（owner/name）', path: '本地检出路径', baseBranch: '基线分支', maintainers: '维护者名单', maintainersHint: '输入逗号分隔的 GitHub 登录名。个人仓库的所有者自动包含。此名单只决定公开契约和跨组件改动能否自动走完；敏感路径、审查和必需检查仍然生效。', mergeMode: '合入方式',
        pathHint: '填写 DSH 主机上此仓库检出目录的绝对路径。',
        modelRoute: '模型路由（提供商 → 模型）', effort: '推理强度', noEffort: '不指定（模型默认）', chooseModel: '请选择模型…', chooseEffort: '请选择推理强度或明确选择不指定…',
        nextModel: '下次处理议题时请求的模型', missingModel: '未指定模型，无法启动任务', requestedModel: '请求模型', confirmedModel: '后台确认的模型', unconfirmed: '未确认',
        modelBoundary: '这里显示当前 DSH 的模型目录。能看到模型不保证实际请求成功，也不代表独立 CLI 执行器有权调用。',
        modelTiming: '保存不会切换运行中的会话，也不会重试议题。', legacyEnabled: '此仓库已启用，但因未指定模型而暂不监听。保存模型后会恢复监听；若希望保持停用，请先暂停。',
        loadingModels: '正在读取 Web 模型目录…', noModels: 'Web 目录中没有可选模型。', modelsFailed: '无法读取 Web 模型目录。', partialModels: '部分提供商的目录读取失败。',
        staleModel: '此选择已不在 Web 目录中。请在保存或启用前编辑模型或推理强度。', refreshModels: '刷新模型目录',
        branch: '推送分支 · 需审批', direct: '直接推送', pr: '拉取请求',
        branchHint: '推送修复分支，等待审批后再合入。', directHint: '普通改动通过独立复验和仓库要求的检查后自动推送到 main；重大改动先在本机审核。', prHint: '普通改动由 Chronos 自动开 PR，独立复验和必需检查通过后自动合入，无需提报人点击同意。仍遵守 GitHub 分支保护规则。',
        addHint: '新仓库默认暂停。', editTitle: '编辑 {repo}', editHint: '请等尚未结束的任务完成后，再修改这些设置。',
        pauseTitle: '暂停 {repo}？', pauseHint: '停止接收此仓库的新任务。已开始的任务仍可能继续执行至完成。',
        enableTitle: '启用 {repo}？', enableHint: '每个新议题都会启动本地调查。先配置独立复验。npm 项目请运行 chronos-prepare-npm-container <仓库路径>，把验证通过后输出的 solverContainer 保存到本仓库设置。',
        removeTitle: '移除 {repo}？', removeHint: '仅从配置中移除该条目，不会删除本地检出目录或 GitHub 仓库。已开始的任务仍可能继续执行至完成。',
        failed: '无法读取仓库列表。', rejected: '无法保存这些设置。', localOnly: '请通过已登录所有者的 DSH 界面管理仓库。本机模式要求 DSH 监听 loopback 地址并使用 `managementAccess: local`；可信内网部署可在 Chronos 插件配置（`cordis.patch.yml`）中改为 `managementAccess: network`。',
        accessListener: '当前 DSH 监听在非 loopback 地址，`managementAccess: local` 无法允许此浏览器管理仓库。可信内网部署请在 Chronos 插件配置（`cordis.patch.yml`）中设置 `managementAccess: network`；否则请让 DSH 只监听 loopback 地址。',
        accessPeer: '请求来自非 loopback 地址。请改用 DSH 的 loopback 地址打开界面；可信内网部署也可在 Chronos 插件配置（`cordis.patch.yml`）中设置 `managementAccess: network`。',
        accessHost: '请求的 Host 不是 loopback 地址。请用 http://127.0.0.1:<端口> 或 http://localhost:<端口> 打开 DSH；可信内网部署也可在 Chronos 插件配置（`cordis.patch.yml`）中设置 `managementAccess: network`。',
        accessHostMismatch: '请求的 Host 与当前 DSH 监听地址不匹配。请使用 DSH 实际监听的地址和端口打开界面；可信内网部署也可在 Chronos 插件配置（`cordis.patch.yml`）中设置 `managementAccess: network`。',
        accessForwarded: '请求带有转发头（如 X-Forwarded-*），Chronos 拒绝经反向代理的管理请求。请直连 DSH；`managementAccess: network` 不能绕过此检查。',
        accessAuthorities: 'DSH 当前信任远程请求 authority，Chronos 不接受这种所有者管理请求。请移除远程/受信任主机部署设置并直连 DSH。',
        accessOwner: '当前浏览器不是已登录的 DSH 所有者会话。请以所有者登录 DSH，并从该窗口打开 Chronos。',
        accessOrigin: '请求并非由当前 DSH Web 界面发出。请从 DSH 界面打开 Chronos 后重试。',
        stale: '仓库配置已在别处更改。请重新加载列表，核对最新配置后再操作。重新加载将放弃本次草稿。',
        uncertain: '无法确认更改是否已保存。请重新加载列表，核对已保存的设置后再操作。重新加载将放弃本次草稿。',
        statusRunning: '监听器运行中', statusStarting: '监听器正在启动', statusError: '监听器未能运行', statusStopped: '监听器已停止', statusDisabled: '没有已启用的仓库',
        pollEvery: '每 {seconds} 秒轮询', lastPoll: '上次轮询 {time}', notPolled: '尚未轮询',
        phaseQueued: '排队中', phaseWorking: '处理中', phaseDone: '已完成', phaseActive: '进行中', phasePending: '重大改动待审核', phaseHeld: '受阻或策略限制', blockedWork: '处理受阻', policyHold: '仓库策略限制', allRepos: '全部仓库合计', issueCounts: '各状态议题数', countsUnavailable: '议题统计暂不可用。',
        issueHistory: '议题处理记录', noActivity: 'Chronos 尚未收到此仓库的议题。', viewIssue: '打开 GitHub 议题', openSession: '打开可交互会话', untitled: '未命名',
        watcherHandover: '正在等待上一轮监听器收尾。Chronos 就绪后，此列表会自动更新。',
        openingSession: '正在打开会话…', openSessionFailed: '无法打开原会话，仍可在议题卡查看记录。',
        analyzeWorktree: '新建分析会话', openingAnalysis: '正在打开分析工作区…',
        analyzeWorktreeFailed: '无法打开分析会话，请刷新后重试。',
        analyzeWorktreeStale: '议题状态已变化或工作树不可用，请刷新议题卡。',
        previewSession: '查看原会话记录（只读）', hideSession: '收起会话记录', readingSession: '正在读取会话记录…', sessionHistoryTitle: '原会话 · 只读预览',
        emptySessionHistory: '预览中没有文本消息。', partialSessionHistory: '仅显示近期文本，部分消息或内容已省略。', sessionUser: '输入', sessionAssistant: '助手',
        sessionHistoryFailed: '未能读取原会话记录，请重试。', sessionHistoryStale: 'Chronos 无法核对关联会话，请刷新议题卡。',
        sessionHistoryUnbound: '这条旧记录缺少审核版本，无法核对关联会话。',
        interactiveSessionWarning: '打开可交互会话后，桌面端即使空闲也可能持有写权，导致 Chronos 无法执行审批意见。',
        sessions: '议题列表', scopeAll: '全部仓库', sessionListTitle: '{scope} · {status} · 议题列表', noMatchingIssues: '所选范围内暂无此状态的议题。', noSession: '尚未关联会话。',
        repoGone: '此仓库已不在配置列表中。', previous: '上一页', next: '下一页', pageOf: '第 {page} 页，共 {pages} 页',
      },
    }

    // Match the host Plugin Manager type scale; the native sidebar owns its own label.
    const css = `
.dk-chronos {box-sizing:border-box; width:100%; height:100%; min-width:0; min-height:0; overflow:auto; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-base); font:inherit; font-size:13px; line-height:1.5; overflow-wrap:anywhere}
.dk-chronos *, .dk-chronos *::before {box-sizing:border-box}
.dk-chronos [hidden] {display:none !important}
.dk-chronos .dc-page {container-type:inline-size; max-width:60rem; margin:auto; padding:clamp(1rem,4%,2.75rem); padding-top:calc(var(--dsh-frame-top-clearance,0px) + 1.25rem); padding-bottom:4rem}
.dk-chronos h1,.dk-chronos h2,.dk-chronos h3,.dk-chronos p,.dk-chronos dl,.dk-chronos dd {margin:0}
.dk-chronos h1,.dk-chronos h2,.dk-chronos h3 {font-weight:600}
.dk-chronos h1 {font-size:18px; line-height:1.35}
.dk-chronos h2 {font-size:15px}
.dk-chronos h3 {font-size:14px}
.dk-chronos .dc-badge,.dk-chronos dt,.dk-chronos label small {font-size:12px}
.dk-chronos .dc-caption,.dk-chronos dt {color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-intro {max-width:68ch; margin-top:.4rem}
.dk-chronos .dc-bar,.dk-chronos .dc-controls {display:flex; align-items:center; flex-wrap:wrap; gap:.5rem}
.dk-chronos .dc-bar {justify-content:space-between; gap:.75rem; margin:1.6rem 0 .85rem}
.dk-chronos .dc-list {list-style:none; padding:0; margin:0; display:grid; gap:.65rem}
.dk-chronos .dc-card {padding:1rem; border:1px solid var(--dsw-alias-settings-card-stroke); border-radius:var(--dsw-radius-md); background:var(--dsw-alias-settings-card-fill)}
.dk-chronos .dc-card > * + *,.dk-chronos .dc-stack > * + * {margin-top:.8rem}
.dk-chronos .dc-settings {margin-top:2.5rem; padding-top:1.15rem; border-top:1px solid var(--dsw-alias-settings-card-stroke)}
.dk-chronos .dc-settings-head {display:flex; align-items:baseline; flex-wrap:wrap; gap:.15rem .9rem}
.dk-chronos .dc-settings-head h2 {font-size:14px; flex-shrink:0}
.dk-chronos .dc-settings-row {display:flex; align-items:center; flex-wrap:wrap; gap:.5rem; margin-top:.7rem}
.dk-chronos .dc-settings-row select {flex:1 1 15rem; width:auto; min-width:9rem}
.dk-chronos .dc-settings-note {margin-top:.45rem}
.dk-chronos .dc-settings-note:empty {display:none}
.dk-chronos .dc-badge {display:inline-flex; align-items:center; gap:.4em; padding:.1em .6em; border-radius:var(--dsw-radius-pill,999px); color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-card-fill); white-space:nowrap}
.dk-chronos .dc-badge[data-enabled] {border:1px solid var(--dsw-alias-settings-card-stroke); background:transparent}
.dk-chronos .dc-badge[data-enabled]::before {content:''; width:.4rem; height:.4rem; border-radius:50%; background:currentColor}
.dk-chronos .dc-badge[data-enabled=true] {border-color:transparent; background:var(--dsw-alias-state-success-tertiary); color:var(--dsw-alias-state-success-primary)}
.dk-chronos dl {display:flex; flex-wrap:wrap; gap:.45rem 1.5rem}
.dk-chronos dl > div:first-child {width:100%}
.dk-chronos button,.dk-chronos input,.dk-chronos select {font:inherit; color:inherit; border:1px solid var(--dsw-alias-border-l4); border-radius:var(--dsw-radius-sm); background:var(--dsw-alias-bg-layer-1); max-width:100%}
.dk-chronos button {cursor:pointer; padding:.32em .8em; min-height:2.2em}
.dk-chronos button:hover:not(:disabled) {background:var(--dsw-alias-interactive-bg-hover)}
.dk-chronos .dc-primary {background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground)}
.dk-chronos .dc-primary:hover:not(:disabled) {background:var(--dsw-alias-button-primary-hover)}
.dk-chronos .dc-danger {color:var(--dsw-alias-state-error-primary)}
.dk-chronos button:disabled {cursor:default; opacity:.55}
.dk-chronos :focus-visible {outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)); outline-offset:2px}
.dk-chronos .dc-editor {max-width:36rem; margin-top:1.6rem}
.dk-chronos .dc-back {display:flex; margin-bottom:-.35rem}
.dk-chronos label {display:grid; gap:.24rem; font-weight:500}
.dk-chronos input,.dk-chronos select {padding:.48em .65em; min-width:0; width:100%}
.dk-chronos label small {color:var(--dsw-alias-label-secondary); font-weight:400}
.dk-chronos .dc-alert {margin:.8rem 0; padding:.6rem .8rem; border-inline-start:3px solid var(--dsw-alias-state-warn-primary); background:var(--dsw-alias-card-fill)}
.dk-chronos .dc-alert button {margin-top:.45rem}
.dk-chronos .dc-action-status:not(:has(p:not(:empty))) {margin:0}
.dk-chronos .dc-action-status p {white-space:pre-line}
.dk-chronos .dc-action-status p:empty {position:absolute; width:1px; height:1px; overflow:hidden; padding:0; margin:0; border:0}
.dk-chronos .dc-status:not(:empty) {margin:.7rem 0; color:var(--dsw-alias-label-secondary)}
@media (pointer:coarse) {.dk-chronos button {min-height:44px}.dk-chronos input,.dk-chronos select {font-size:max(16px,1em)}}
.dk-chronos .dc-status-strip {display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:.75rem 0; margin:1.5rem 0 .25rem; padding:1rem 1.2rem; border:1px solid var(--dsw-alias-settings-card-stroke); border-radius:var(--dsw-radius-md); background:var(--dsw-alias-settings-card-fill)}
.dk-chronos .dc-strip-status {grid-column:1/-1; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.4rem 1rem}
.dk-chronos .dc-strip-total {grid-column:1/-1; padding-top:.65rem; border-top:1px solid var(--dsw-alias-settings-card-stroke); font-size:12px; color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-strip-total .dc-counts {margin-top:.5rem}
.dk-chronos .dc-strip-head {display:flex; align-items:center; gap:.45rem}
.dk-chronos .dc-dot {width:.55rem; height:.55rem; border-radius:50%; background:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-dot[data-tone=ok] {background:var(--dsw-alias-state-success-primary)}
.dk-chronos .dc-dot[data-tone=warn] {background:var(--dsw-alias-state-warn-primary)}
.dk-chronos .dc-dot[data-tone=error] {background:var(--dsw-alias-state-error-primary)}
.dk-chronos .dc-strip-meta {display:flex; flex-wrap:wrap; gap:.2rem 1rem; color:var(--dsw-alias-label-secondary); font-size:12px}
.dk-chronos .dc-counts {display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:0}
.dk-chronos .dc-counts > div {min-width:0; padding:0 .65rem; border-inline-start:1px solid var(--dsw-alias-settings-card-stroke)}
.dk-chronos .dc-counts > div:first-child {padding-inline-start:0; border-inline-start:0}
.dk-chronos .dc-count-button {display:grid; gap:.2rem; width:100%; padding:.12rem .25rem; text-align:start; border:0; background:transparent}
.dk-chronos .dc-count-label {font-size:12px; color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-count-value {font-size:21px; line-height:1.25; font-weight:600; font-variant-numeric:tabular-nums}
.dk-chronos .dc-count-button[data-active=false] .dc-count-value {color:var(--dsw-alias-label-secondary); font-weight:500}
.dk-chronos .dc-strip-total .dc-count-value {font-size:18px}
.dk-chronos [data-active=true][data-tone=working] .dc-count-value {color:var(--dsw-alias-state-business-primary)}
.dk-chronos [data-active=true][data-tone=warning] .dc-count-value {color:var(--dsw-alias-state-warn-primary)}
.dk-chronos [data-active=true][data-tone=failed] .dc-count-value {color:var(--dsw-alias-state-error-primary)}
.dk-chronos [data-active=true][data-tone=done] .dc-count-value {color:var(--dsw-alias-state-success-primary)}
.dk-chronos .dc-repositories {gap:0; overflow:hidden; border:1px solid var(--dsw-alias-settings-card-stroke); border-radius:var(--dsw-radius-md); background:var(--dsw-alias-settings-card-fill)}
.dk-chronos .dc-repositories > .dc-repo {padding:1.15rem 1.2rem; border:0; border-radius:0; background:transparent}
.dk-chronos .dc-repositories > .dc-repo + .dc-repo {border-top:1px solid var(--dsw-alias-settings-card-stroke)}
.dk-chronos .dc-repo > * + * {margin-top:1rem}
.dk-chronos .dc-repo-head {display:flex; align-items:center; gap:1rem; min-width:0}
.dk-chronos .dc-repo-title {display:flex; align-items:center; flex:1; flex-wrap:wrap; gap:.5rem; min-width:0}
.dk-chronos .dc-repo-title h3 {font-size:15px}
.dk-chronos .dc-repo-actions {gap:.35rem}
.dk-chronos .dc-repo-actions .dc-danger {margin-inline-start:auto}
.dk-chronos .dc-quiet {border-color:transparent; background:transparent; color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-quiet:hover:not(:disabled) {color:var(--dsw-alias-label-primary)}
.dk-chronos .dc-history {display:inline-flex; align-items:center; gap:.35rem; flex-shrink:0; font-weight:500}
.dk-chronos .dc-strip-error {grid-column:1/-1; color:var(--dsw-alias-state-error-primary)}
@container (max-width:30rem) {
  .dk-chronos .dc-counts {grid-template-columns:repeat(2,minmax(0,1fr)); row-gap:1rem}
  .dk-chronos .dc-counts > div {padding-inline:.425rem}
  .dk-chronos .dc-counts > div:nth-child(odd) {padding-inline-start:0; border-inline-start:0}
  .dk-chronos .dc-repo-head {align-items:flex-start; flex-wrap:wrap; gap:.65rem}
  .dk-chronos .dc-repo-title {flex-basis:100%}
  .dk-chronos .dc-repo-actions .dc-danger {margin-inline-start:0}
}
.dk-chronos .dc-issues > h1 {margin-top:.85rem}
.dk-chronos .dc-pager {justify-content:center; margin-top:1rem}
.dk-chronos .dc-record-head {display:flex; align-items:baseline; gap:.45rem; min-width:0}
.dk-chronos .dc-record-title {min-width:0; font-weight:500}
.dk-chronos .dc-record-head .dc-badge {flex-shrink:0}
.dk-chronos .dc-record-meta {display:flex; flex-wrap:wrap; gap:.2rem .9rem; color:var(--dsw-alias-label-secondary); font-size:12px}
.dk-chronos .dc-reason {flex-basis:100%}
.dk-chronos .dc-link {color:var(--dsw-alias-state-business-primary); font-size:12px; text-decoration:none}
.dk-chronos .dc-link:hover {text-decoration:underline}
.dk-chronos .dc-issue-toolbar {display:flex;justify-content:space-between;align-items:center;gap:1rem;margin:.75rem 0 1.1rem}
.dk-chronos .dc-issue-toolbar h1 {font-size:clamp(18px,3cqi,24px);line-height:1.25}
.dk-chronos .dc-trail {display:flex;align-items:center;flex-wrap:wrap;gap:.4rem;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-trail button {padding:.1rem 0;border:0;background:transparent;color:inherit}
.dk-chronos .dc-issue-card {padding:clamp(.95rem,3cqi,1.55rem);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill)}
.dk-chronos .dc-identity {display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-identity .dc-badge {gap:.35em;color:var(--dsw-alias-label-primary)}
.dk-chronos .dc-identity .dc-badge::before {content:'';width:.45em;height:.45em;border-radius:50%;background:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-identity [data-phase=needs-decision]::before {background:var(--dsw-alias-state-warn-primary)}
.dk-chronos .dc-identity [data-phase=awaiting-approval]::before,.dk-chronos .dc-identity [data-phase=working]::before {background:var(--dsw-alias-state-business-primary)}
.dk-chronos .dc-identity [data-phase=failed]::before {background:var(--dsw-alias-state-error-primary)}
.dk-chronos .dc-identity [data-phase=done]::before {background:var(--dsw-alias-state-success-primary)}
.dk-chronos .dc-issue-card h2 {font-size:clamp(15px,2.4cqi,18px);line-height:1.45;margin-top:.4rem}
.dk-chronos .dc-workflow {min-width:0;padding:.65rem .85rem;background:var(--dsw-alias-bg-base);border-inline-start:3px solid var(--dsw-alias-border-l4)}
.dk-chronos .dc-workflow[data-state=review],.dk-chronos .dc-workflow[data-state=policy] {border-color:var(--dsw-alias-state-warn-primary)}
.dk-chronos .dc-workflow[data-state=blocked] {border-color:var(--dsw-alias-state-error-primary)}
.dk-chronos .dc-workflow[data-state=merged],.dk-chronos .dc-workflow[data-state=no-change] {border-color:var(--dsw-alias-state-success-primary)}
.dk-chronos .dc-workflow dl {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:.45rem .85rem;margin-top:.45rem}
.dk-chronos .dc-workflow small {color:var(--dsw-alias-label-secondary)}
.dk-chronos .dc-change {margin-block:1rem;padding-inline-start:.85rem;border-inline-start:2px solid var(--dsw-alias-state-warn-primary);max-width:80ch}
.dk-chronos .dc-change dl {display:grid;gap:.5rem;margin-top:.4rem}
.dk-chronos .dc-change dd {white-space:pre-line}
.dk-chronos .dc-decision label {font-size:12px;font-weight:600}
.dk-chronos .dc-decision {display:grid;gap:.5rem;margin-block:1rem}
.dk-chronos .dc-decision textarea {display:block;width:100%;min-height:4.6rem;resize:vertical;font:inherit;line-height:1.5;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);padding:.6rem .75rem}
.dk-chronos .dc-decision label {display:grid;gap:.4rem}
.dk-chronos .dc-decision small {color:var(--dsw-alias-label-secondary);font-size:12px}
.dk-chronos .dc-issue-card .dc-primary {font-weight:600;padding-inline:1em}
.dk-chronos .dc-support {padding-top:.65rem;border-top:1px solid var(--dsw-alias-settings-card-stroke);display:flex;align-items:baseline;flex-wrap:wrap;gap:.35rem 1.2rem;color:var(--dsw-alias-label-secondary);font-size:12px}
.dk-chronos .dc-issue-card summary {cursor:pointer;color:var(--dsw-alias-label-secondary);font-size:12px;padding-block:.18rem}
.dk-chronos .dc-support details[open] {flex-basis:100%}
.dk-chronos .dc-remote-diff {max-height:24rem;overflow:auto;white-space:pre;padding:.6rem .75rem;background:var(--dsw-alias-bg-base);font-size:.85em}
.dk-chronos .dc-issue-card code,.dk-chronos .dc-decision p {overflow-wrap:anywhere}
.dk-chronos .dc-support .dc-quiet {padding:0;border:0;background:transparent;font-size:12px}
.dk-chronos .dc-report,.dk-chronos .dc-checks {margin:.6rem 0 .4rem;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.65}
.dk-chronos .dc-report {max-width:82ch}.dk-chronos .dc-report > * + * {margin-top:.55rem}
.dk-chronos .dc-report h4 {font-size:inherit;margin-block:.9rem .2rem}.dk-chronos .dc-report pre {overflow:auto;padding:.5rem;background:var(--dsw-alias-bg-base)}
.dk-chronos .dc-report ul,.dk-chronos .dc-checks ul {margin-block:.25rem;padding-inline-start:1.4rem}
.dk-chronos .dc-report a {color:var(--dsw-alias-state-business-primary);text-decoration:underline}
.dk-chronos .dc-checks dl > div:first-child {width:auto}.dk-chronos .dc-checks dl {gap:.4rem 1.5rem}
@media (pointer:coarse) {.dk-chronos .dc-decision textarea {font-size:max(16px,1em)}}
`

    function Icon({ size = 18 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
        h('circle', { cx: 12, cy: 12, r: 8.75 }), h('path', { d: 'M12 6.8V12l3.6 2.4' }))
    }

    const phaseNames = ['queued', 'working', 'awaiting-approval', 'needs-decision', 'done', 'failed']
    const watchPhases = ['starting', 'running', 'error', 'stopped']
    const phaseKey = phase => phase === 'queued' ? 'phaseQueued' : phase === 'working' ? 'phaseWorking'
      : phase === 'done' ? 'phaseDone' : phase === 'failed' ? 'failedIssue' : phase

    const issuePhaseKey = (phase, wait, kind) => kind === 'policy' ? 'policyHold' : kind === 'blocked' && phase !== 'reconciling' ? (phase === 'failed' ? 'failedIssue' : 'blockedWork') : ['awaiting-ci', 'needs-input'].includes(wait) ? wait : phaseKey(phase)

    // A malformed status must never take the settings list offline: drop it and
    // keep the repository rows.
    function validStatus(status) {
      const repos = status?.repos
      return !!status && typeof status === 'object' && typeof status.enabled === 'boolean' && watchPhases.includes(status.phase)
        && typeof status.error === 'string' && (status.startedAt === null || typeof status.startedAt === 'string')
        && (status.lastPollAt === null || typeof status.lastPollAt === 'string')
        && (status.intervalSec === null || (Number.isSafeInteger(status.intervalSec) && status.intervalSec > 0))
        && !!repos && typeof repos === 'object' && !Array.isArray(repos)
        && Object.values(repos).every(r => !!r && typeof r === 'object' && typeof r.paused === 'boolean')
    }

    const recordedTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    const fullSha = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
    function validReview(rec) {
      const r = rec.review, merge = rec.merge
      if (merge !== undefined && !(rec.phase === 'done' && merge && fullSha(merge.sha) && ['manual', 'auto'].includes(merge.trigger)
        && ['pr', 'direct'].includes(merge.method) && typeof merge.target === 'string' && typeof merge.at === 'string')) return false
      const feedbackOnly = rec.phase === 'done' && r?.phase === 'done' && !r.canDiff && !r.canRemote && !r.canInstruct && !r.approvalStage && !r.remoteCandidate && !r.hasCommits && Number.isSafeInteger(rec.pendingFeedback) && rec.pendingFeedback > 0
      return r === undefined || (!!r && (feedbackOnly || ['awaiting-approval', 'needs-decision', 'failed'].includes(rec.phase))
        && (r.phase === rec.phase || r.phase === 'reconciling') && typeof r.summary === 'string' && typeof r.target === 'string'
        && Array.isArray(r.reasons) && r.reasons.every(v => typeof v === 'string') && (r.headSha === '' || fullSha(r.headSha))
        && ['hasCommits', 'canDiff', 'canInstruct'].every(k => typeof r[k] === 'boolean')
        && (r.mergeMode === undefined || modes.includes(r.mergeMode))
        && (r.remoteCandidate === undefined || (typeof r.remoteCandidate === 'boolean' && (!r.remoteCandidate || !r.canDiff)))
        && (r.canRemote === undefined || typeof r.canRemote === 'boolean')
        && (!r.canRemote || (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(rec.revision)
          && (r.phase === 'failed' ? r.canInstruct : fullSha(r.headSha) && ['awaiting-approval', 'needs-decision'].includes(r.phase))))
        && (!r.canDiff || (r.hasCommits && fullSha(r.headSha) && ['awaiting-approval', 'needs-decision'].includes(r.phase)))
        && ['passed', 'failed', 'unknown'].includes(r.agentTest) && ['passed', 'failed', 'not-run'].includes(r.verification)
        && (r.verification === 'not-run' ? r.verificationSha === '' : fullSha(r.verificationSha) && r.verificationSha === r.headSha)
        && (!r.canInstruct || (['needs-decision', 'awaiting-approval', 'failed'].includes(r.phase) && typeof rec.revision === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(rec.revision) && /^session-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(rec.sessionId))))
    }

    function safeReportLink(href) {
      if (typeof href !== 'string' || !/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(href) || /[\s\\<>"`]/u.test(href)) return false
      try { const url = new URL(href); return !url.username && !url.password && url.href === href } catch { return false }
    }
    function validReport(blocks) {
      const part = p => p && typeof p.text === 'string' && (p.kind === 'text' || p.kind === 'code' || (p.kind === 'link' && safeReportLink(p.href)))
      return Array.isArray(blocks) && blocks.every(b => b && (b.type === 'code' ? typeof b.code === 'string'
        : ['paragraph', 'heading', 'list'].includes(b.type) && Array.isArray(b.lines) && b.lines.every(line => Array.isArray(line) && line.every(part))))
    }
    function issuePage(data, { repo, phases, attention }) {
      if (data?.repo !== repo || (attention && data.attention !== attention) || (phases && (!Array.isArray(data.phases) || data.phases.length !== phases.length
        || !phases.every(phase => data.phases.includes(phase)))) || !Number.isSafeInteger(data.page) || data.page < 1
        || !Number.isSafeInteger(data.pageCount) || data.pageCount < data.page || !Array.isArray(data.records)
        || !data.records.every(rec => Number.isSafeInteger(rec?.number) && rec.number > 0 && typeof rec.title === 'string'
          && (!phases || (typeof rec.repo === 'string' && rec.repo.length > 0 && (repo === null || rec.repo === repo) && phases.includes(rec.phase)))
          && (!attention || (attention === 'major' ? rec.attentionKind === 'major' : ['blocked', 'policy'].includes(rec.attentionKind)))
          && (repo === null || rec.repo === undefined || rec.repo === repo) && validReview(rec) && phaseNames.includes(rec.phase) && typeof rec.author === 'string' && typeof rec.reason === 'string'
          && typeof rec.sessionId === 'string' && (rec.revision === undefined || typeof rec.revision === 'string')
          && (rec.canAnalyzeWorktree === undefined || typeof rec.canAnalyzeWorktree === 'boolean')
          && typeof rec.issueUrl === 'string' && (!rec.issueUrl || rec.issueUrl.startsWith('https://'))
          && (rec.updatedAt === null || typeof rec.updatedAt === 'string'))) throw new Error('Invalid issue history')
      // Formatting is optional; a malformed block must never hide an otherwise valid issue.
      for (const { review } of data.records) if (review?.report !== undefined && !validReport(review.report)) delete review.report
      return data
    }

    // Stable owner-admission codes from the host. Anything unrecognized falls
    // back to the generic local-owner message; raw server text is never shown.
    const ownerAccessKeys = {
      LISTENER_NOT_LOOPBACK: 'accessListener',
      REMOTE_PEER: 'accessPeer',
      HOST_NOT_LOOPBACK: 'accessHost',
      HOST_MISMATCH: 'accessHostMismatch',
      HOST_INVALID: 'accessHostMismatch',
      FORWARDED_HEADERS: 'accessForwarded',
      REMOTE_AUTHORITIES: 'accessAuthorities',
      OWNER_SESSION_REQUIRED: 'accessOwner',
      ORIGIN_MISMATCH: 'accessOrigin',
      CROSS_SITE_REQUEST: 'accessOrigin',
      CSRF_MARKER_REQUIRED: 'accessOrigin',
    }
    const ownerAccessKey = code => typeof code === 'string' && Object.hasOwn(ownerAccessKeys, code) ? ownerAccessKeys[code] : null

    function httpError(action, status, data) {
      const err = Object.assign(new Error(typeof data?.error === 'string' ? data.error : ''), { status })
      if (typeof data?.code === 'string') err.code = data.code
      if ([409, 503].includes(status) && ['request-changes', 'retry-failed', 'reset-rerun'].includes(action)) {
        const keys = status === 409
          ? { CHRONOS_BASE_ADVANCED: 'baseAdvanced', CHRONOS_RETRY_BASE_ADVANCED: 'retryBaseAdvanced', CHRONOS_RESET_WORKTREE_CHANGED: 'resetWorktreeChanged',
            CHRONOS_RESET_REPO_BUSY: 'resetRepoBusy', ...(action === 'reset-rerun' && { REMOTE_FIX_CONFLICT: 'resetWorktreeChanged' }) }
          : { CHRONOS_GIT_READ_UNAVAILABLE: 'retryGitUnavailable' }
        if (Object.hasOwn(keys, data?.code)) err.feedbackKey = keys[data.code]
      }
      if (status === 503 && ['approve-publish', 'approve-merge', 'approve-publish-merge'].includes(action) && data?.code === 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE') {
        err.feedbackKey = 'deliveryNetworkUnavailable'
      }
      if (status === 409 && action === 'instruction' && data?.code === 'CHRONOS_SESSION_IN_USE') err.feedbackKey = 'reviewSessionInUse'
      if (status === 409 && ['remote-diff', 'instruction'].includes(action)) {
        const keys = { REMOTE_FIX_CONFLICT: 'remoteFeedbackConflict', REMOTE_NO_CANDIDATE: 'remoteEmpty', REMOTE_WORKTREE_CONFLICT: 'remoteWorktree', REMOTE_CANDIDATE_CHANGED: 'remoteChanged', REMOTE_CHECK_FAILED: 'remoteCheckFailed', REMOTE_MERGE_UNCONFIRMED: 'remoteMergeUnknown' }
        if (Object.hasOwn(keys, data?.code)) err.feedbackKey = keys[data.code]
      }
      return err
    }

    async function request(payload, signal) {
      const response = await fetch('/api/dk-dsh-chronos/repos', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'x-dk-chronos': '1' }, body: JSON.stringify(payload),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw httpError(payload.action, response.status, data)
      if (payload.action === 'models') return modelCatalog(data)
      if (['diff', 'remote-diff'].includes(payload.action)) return data
      if (['approve-publish', 'approve-merge', 'approve-publish-merge', 'request-changes'].includes(payload.action)) {
        if (data?.ok !== true || data.action !== payload.action || data.number !== payload.number) throw new Error('Invalid decision response')
        return data
      }
      if (payload.action === 'instruction') {
        if (!acceptedInstruction(data, payload.number)) throw new Error('Invalid review response')
        return data
      }
      if (['redispatch', 'reset-rerun', 'retry-failed'].includes(payload.action)) {
        if (data?.ok !== true || data.action !== payload.action || data.number !== payload.number ||
            (data.queued !== undefined && typeof data.queued !== 'boolean')) throw new Error('Invalid dispatch response')
        return data
      }
      if (payload.action === 'issues') return issuePage(data, payload)
      if (typeof data?.revision !== 'string' || !Array.isArray(data.repos) || !data.repos.every(r =>
        typeof r?.repo === 'string' && typeof r.path === 'string' && typeof r.baseBranch === 'string' && modes.includes(r.mergeMode) && typeof r.enabled === 'boolean')) throw new Error()
      if (data.status !== undefined && !validStatus(data.status)) delete data.status
      if (data.executionMode !== undefined && !validExecutionMode(data.executionMode)) delete data.executionMode
      if (payload.action === 'set-mode' && !confirmsMode(data, payload.mode)) throw new Error('Unconfirmed execution mode')
      return data
    }

    function validExecutionMode(mode) {
      if (!Array.isArray(mode?.options) || typeof mode.explicit !== 'boolean' ||
        (mode.catalogUnavailable !== undefined && typeof mode.catalogUnavailable !== 'boolean')) return false
      const ids = new Set()
      for (const row of mode.options) {
        if (typeof row?.id !== 'string' || !row.id || ids.has(row.id) || typeof row.available !== 'boolean' ||
          typeof row.reason !== 'string' || (row.name !== undefined && typeof row.name !== 'string')) return false
        ids.add(row.id)
      }
      return ids.has(mode.selected)
    }

    const confirmsMode = (snapshot, mode) => snapshot.executionMode?.selected === mode && snapshot.executionMode?.explicit === true

    function modelCatalog(data) {
      if (typeof data?.partial !== 'boolean' || !Array.isArray(data.routes) || !data.routes.every(r =>
        typeof r?.provider === 'string' && typeof r.model === 'string' && Array.isArray(r.efforts) && r.efforts.every(e => typeof e === 'string'))) throw new Error('Invalid model catalog')
      const byProvider = new Map()
      for (const r of data.routes) {
        if (!byProvider.has(r.provider)) byProvider.set(r.provider, [])
        byProvider.get(r.provider).push(r)
      }
      const route = s => byProvider.get(s?.provider)?.find(r => r.model === s.model)
      return { routes: data.routes, byProvider, partial: data.partial, route, supports(s) {
        const found = route(s)
        return !!found && (s.reasoningEffort === undefined || found.efforts.includes(s.reasoningEffort))
      } }
    }

    // The host owns enabled:false on add. Never send a whole row back: editing
    // the public projection must not alter unexposed settings or identity.
    function instruction({ repo, number, revision }, note, preview) {
      if (typeof note !== 'string' || !note.trim() || note.length > 2000) throw new Error('Invalid review instructions')
      if (preview && (!fullSha(preview.headSha) || !fullSha(preview.baseSha) || preview.headSha === preview.baseSha)) throw new Error('Invalid remote preview')
      return { action: 'instruction', repo, number, revision, note, ...(preview && { headSha: preview.headSha, baseSha: preview.baseSha }) }
    }
    const repositories = {
      list: signal => request({ action: 'list' }, signal),
      issues: (repo, page, signal) => request({ action: 'issues', repo, page }, signal),
      sessions: (repo, groupKey, page, signal) => {
        const { phases, attention } = issueSummaryGroups.find(group => group.key === groupKey)
        return request({ action: 'issues', repo, phases, ...(attention && { attention }), page }, signal)
      },
      models: signal => request({ action: 'models' }, signal),
      async instruct(row, note, signal, preview) { return request(instruction(row, note, preview), signal) },
      async approve(row, signal) { return request(approval(row), signal) },
      async requestChanges(row, note, signal) { return request(changeRequest(row, note), signal) },
      dispatch: (action, { repo, number, revision }, signal) => request({ action, repo, number, revision }, signal),
      async remoteDiff({ repo, number, revision, target }, signal) {
        const data = await request({ action: 'remote-diff', repo, number, revision }, signal)
        if (!fullSha(data?.headSha) || !fullSha(data.baseSha) || data.headSha === data.baseSha || data.branch !== `fix/issue-${number}`
          || !data.baseBranch || data.baseBranch !== target || !Number.isSafeInteger(data.commitsAhead) || data.commitsAhead < 1
          || typeof data.text !== 'string' || data.text.length > 65536 || typeof data.truncated !== 'boolean') throw new Error('Invalid remote diff')
        return data
      },
      async diff(row, signal) {
        const { repo, number, revision } = row
        const data = await request({ action: 'diff', repo, number, revision }, signal)
        if (!fullSha(data?.headSha) || data.headSha !== row.headSha || typeof data.text !== 'string' || data.text.length > 65536 || typeof data.truncated !== 'boolean') throw new Error('Invalid reviewed diff')
        if (row.approvalStage && (!fullSha(row.baseSha) || data.baseSha !== row.baseSha || data.text === '')) throw new Error('Invalid local candidate diff')
        return data
      },
      save(action, fields, revision, signal) {
        if (action === 'set-mode') return request({ action, revision, mode: fields.mode }, signal)
        const { repo, path, baseBranch, mergeMode, maintainers } = fields
        if (action === 'add' || action === 'edit') {
          const { provider, model, reasoningEffort } = fields.modelSelection
          const modelSelection = { provider, model, ...(reasoningEffort !== undefined && { reasoningEffort }) }
          const value = { path, baseBranch, mergeMode, modelSelection, maintainers: maintainers ?? [] }
          return request(action === 'add' ? { action, value: { repo, ...value }, revision } : { action, repo, value, revision }, signal)
        }
        if (action === 'remove') return request({ action, repo, revision }, signal)
        if (action === 'enable' || action === 'pause') return request({ action: 'toggle', repo, enabled: action === 'enable', revision }, signal)
        throw new Error('Unknown repository action')
      },
    }

    function Button({ children, primary, danger, ...props }) {
      return h('button', { type: 'button', className: primary ? 'dc-primary' : danger ? 'dc-danger' : undefined, ...props }, children)
    }

    const routeKey = r => JSON.stringify([r.provider, r.model])
    const routeLabel = r => `${r.provider} → ${r.model}`
    const modelLabel = s => `${routeLabel(s)}${s.reasoningEffort ? ` · ${s.reasoningEffort}` : ''}`

    // The overview groups states; issue history and the repository protocol keep all six phases.
    const issueSummaryGroups = [
      { key: 'active', label: 'phaseActive', tone: 'working', phases: ['queued', 'working'] },
      { key: 'pending', label: 'phasePending', tone: 'warning', attention: 'major', phases: ['awaiting-approval', 'needs-decision'] },
      { key: 'done', label: 'phaseDone', tone: 'done', phases: ['done'] },
      { key: 'held', label: 'phaseHeld', tone: 'held', attention: 'held', phases: ['awaiting-approval', 'needs-decision', 'failed'] },
    ]
    const knownCount = value => Number.isSafeInteger(value) && value >= 0
    const issueSummary = values => {
      const sum = values.every(knownCount) ? values.reduce((total, n) => total + n, 0) : null
      return knownCount(sum) ? sum : null
    }
    const summarizeIssues = (counts = {}) => Object.fromEntries(issueSummaryGroups.map(({ key, phases, attention }) =>
      [key, issueSummary((attention ? [attention] : phases).map(phase => counts[phase]))]))

    function IssueCounts({ counts, t, scope, disabled, onSelect }) {
      const values = summarizeIssues(counts ?? {})
      return h('div', { className: 'dc-counts', role: 'group', 'aria-label': `${scope} · ${t('issueCounts')}` }, issueSummaryGroups.map(group => {
        const value = values[group.key], status = t(group.label)
        return h('div', { key: group.key }, h('button', { type: 'button', className: 'dc-count-button', disabled: disabled || value === null,
          'data-active': value > 0, 'data-tone': group.tone, 'aria-label': `${t('sessionListTitle', { scope, status })}: ${value ?? t('countsUnavailable')}`,
          onClick: e => onSelect(group, e.currentTarget) },
        h('span', { className: 'dc-count-label' }, status, value !== null && h('span', { 'aria-hidden': true }, ' →')),
        h('span', { className: 'dc-count-value' }, value ?? '—')))
      }))
    }

    function StatusStrip({ status, repos, t, open, disabled }) {
      if (!status) return null
      // Sum only configured rows and known values from the same snapshot.
      const totals = Object.fromEntries([...phaseNames, 'major', 'held'].map(phase =>
        [phase, issueSummary(repos.map(({ repo }) => status.repos[repo]?.counts?.[phase]))]))
      const tone = status.phase === 'running' ? 'ok' : status.phase === 'error' ? 'error' : status.phase === 'starting' ? 'warn' : 'idle'
      const label = status.phase === 'running' ? 'statusRunning' : status.phase === 'starting' ? 'statusStarting'
        : status.phase === 'error' ? 'statusError' : status.enabled ? 'statusStopped' : 'statusDisabled'
      return h('section', { className: 'dc-status-strip', 'data-tone': tone, 'aria-label': t(label) },
        h('div', { className: 'dc-strip-status' },
          h('div', { className: 'dc-strip-head' }, h('span', { className: 'dc-dot', 'data-tone': tone, 'aria-hidden': true }), h('strong', null, t(label))),
          h('div', { className: 'dc-strip-meta' },
            status.intervalSec && h('span', null, t('pollEvery', { seconds: String(status.intervalSec) })),
            h('span', null, status.lastPollAt ? t('lastPoll', { time: new Date(status.lastPollAt).toLocaleTimeString() }) : t('notPolled')))),
        repos.length > 0 && h('div', { className: 'dc-strip-total' }, h('strong', null, t('allRepos')),
          h(IssueCounts, { counts: totals, t, scope: t('scopeAll'), disabled, onSelect: (group, button) => open('issueHistory', null, button, group) })),
        status.error && h('p', { className: 'dc-strip-error', role: 'status' }, status.error))
    }

    function InstructionForm({ t, note = '', disabled, canSend = true, changesOnly = false, needsAnswer = false, change, discard, submit }) {
      const ready = !disabled && canSend && !!note.trim() && note.length <= 2000
      const [label, hint, action] = !changesOnly ? ['decisionNote', 'decisionHint', 'sendInstructions']
        : needsAnswer ? ['answerNote', 'answerHint', 'sendAnswer'] : ['changeNote', 'changeHint', 'sendChanges']
      return h('form', { className: 'dc-decision', onSubmit: e => { e.preventDefault(); if (ready) submit(note) } },
        h('label', null, t(label), h('textarea', { rows: 3, maxLength: 2000, required: true, value: note, disabled,
          placeholder: t(hint), onChange: e => change(e.target.value) })),
        changesOnly && h('small', null, t('changeScope')),
        h('div', { className: 'dc-controls' }, h(Button, { primary: !changesOnly, type: 'submit', disabled: !ready }, t(action)),
          note && discard && h(Button, { className: 'dc-quiet', disabled, onClick: discard }, t('cancel'))))
    }

    // A change of stage or either endpoint invalidates what was shown, even on the same issue/revision.
    const localBinding = row => JSON.stringify([row.repo, row.number, row.revision, row.phase, row.approvalStage, row.branch, row.target, row.baseSha, row.headSha])
    function DiffPreview({ row, t, repositories, disabled }) {
      const [shown, setPreview] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), request = useRef(null)
      const binding = localBinding(row), preview = shown?.binding === binding && shown.result
      useEffect(() => () => request.current?.abort(), [])
      const toggle = async () => {
        if (preview) { setPreview(null); return }
        if (request.current) return
        const ctl = new AbortController(); request.current = ctl; setBusy(true); setError('')
        try { const result = await repositories.diff(row, ctl.signal); if (!ctl.signal.aborted) setPreview({ binding, result }) }
        catch (err) { if (!ctl.signal.aborted) setError(err.status === 403 ? 'localOnly' : err.status === 409 ? 'diffStale' : 'diffFailed') }
        finally { if (!ctl.signal.aborted) setBusy(false); request.current = null }
      }
      return h('div', null, h(Button, { 'aria-expanded': !!preview, disabled: busy || disabled, onClick: toggle }, t(preview ? 'hideDiff' : 'viewDiff')),
        error && h('p', { role: 'alert' }, t(error)), preview && h('pre', { style: { maxHeight: '24rem', overflow: 'auto' }, tabIndex: 0 }, preview.text || t('noDiff')),
        preview?.truncated && h('p', { className: 'dc-caption' }, t('partialDiff')))
    }

    function Report({ review, t }) {
      const part = (p, i) => p.kind === 'code' ? h('code', { key: i }, p.text)
        : p.kind === 'link' && /^https?:\/\//i.test(p.href) ? h('a', { key: i, href: p.href, target: '_blank', rel: 'noopener noreferrer' }, p.text) : p.text
      return h('details', null, h('summary', null, t('lastReport')), h('div', { className: 'dc-report' },
        review.report ? review.report.map((b, i) => b.type === 'code' ? h('pre', { key: i }, h('code', null, b.code))
          : b.type === 'list' ? h('ul', { key: i }, b.lines.map((line, n) => h('li', { key: n }, line.map(part))))
          : h(b.type === 'heading' ? 'h4' : 'p', { key: i }, b.lines.map((line, n) => h('span', { key: n }, n > 0 && ' ', line.map(part)))))
          : h('p', { style: { whiteSpace: 'pre-wrap' } }, review.summary), review.partialReport && h('small', null, t('partialReport'))))
    }

    // A report, test result or issue title alone is not proof of a behavior change.
    const recordedText = v => typeof v === 'string' ? v.trim() : ''
    const isFeatureReview = (row, kind) => row.phase === 'awaiting-approval' || (row.phase === 'needs-decision' &&
      (kind === 'major' || row.solverWait === 'needs-input' || !!recordedText(row.functionalChange?.after)))
    const unavailableKeys = { starting: 'decisionStarting', stopped: 'decisionStopped', error: 'decisionError', handover: 'decisionHandover', stale: 'decisionStale' }
    function NoLocalDecision({ row, t }) {
      const key = Object.hasOwn(unavailableKeys, row.unavailableReason) ? unavailableKeys[row.unavailableReason] : 'decisionUnavailable'
      return h('p', { className: 'dc-caption' }, `${t('noLocalDecision')} ${t(key)}`)
    }
    function FunctionalChange({ row, kind, waitingReason, t }) {
      const change = row.functionalChange, before = recordedText(change?.before), after = recordedText(change?.after), expected = recordedText(change?.expected)
      const reason = recordedText(change?.reason) || recordedText(waitingReason) || t(kind === 'policy' ? 'policyReason'
        : row.approvalStage === 'publish' ? 'publishReason' : ['merge', 'publish-merge'].includes(row.approvalStage) ? 'mergeReason' : 'decisionReasonUnknown')
      const fact = (label, text) => h('div', null, h('dt', null, t(label)), h('dd', null, text))
      return h('section', { className: 'dc-change', 'aria-label': t('functionalChange') }, h('h3', null, t('functionalChange')),
        h('dl', null, fact('before', before || t('beforeUnknown')), fact(after ? 'after' : expected ? 'expected' : 'outcome', after || expected || t('outcomeUnknown')),
          fact('whyDecide', h(DecisionReason, { reason, t }))))
    }

    function conciseText(value, max = 140) {
      const normalized = String(value || '').replace(/\s+/gu, ' ').trim()
      if (!normalized || normalized.length <= max) return normalized
      const firstSentence = normalized.match(/^.*?(?:[。！？]|[.!?](?=\s|$))/u)?.[0]?.trim()
      if (firstSentence && firstSentence.length >= 12 && firstSentence.length <= max) return firstSentence
      return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`
    }

    // Fold explicit lettered alternatives and long descriptions; always lead with a concise summary.
    function DecisionReason({ reason, t }) {
      const split = /(?:^|\s)(?=A[.、．]\s*)/.exec(reason)
      const choices = split && reason.slice(split.index).trim().split(/\s+(?=[B-Z][.、．]\s*)/)
      const hasChoices = choices?.length > 1 && split.index > 0
      const stem = hasChoices ? reason.slice(0, split.index).trim() : reason
      const summary = conciseText(stem, 140)
      const clipped = summary !== stem || /[\r\n]/.test(stem)
      return h('div', null, h('p', null, summary),
        hasChoices ? h('details', null, h('summary', null, t('options')), clipped && h('p', { style: { whiteSpace: 'pre-wrap' } }, stem), choices.map((s, i) => h('p', { key: i }, s)))
          : clipped && h('details', null, h('summary', null, t('moreDetails')), h('p', { style: { whiteSpace: 'pre-wrap' } }, reason)))
    }

    // A snapshot of this run, never a sequence of guessed past or future events.
    const workflowStages = {
      unconfirmed: ['unconfirmed', 'readOnly'], queued: ['phaseQueued', 'noDecisionNow'], working: ['phaseWorking', 'noDecisionNow'], verifying: ['verifyingStage', 'noDecisionNow'],
      review: ['majorChange', 'ownerDecision'], blocked: ['technicalBlocker', 'noBypass'], policy: ['policyHold', 'checkPolicy'],
      reconciling: ['reconciling', 'noDecisionNow'], merged: ['mergeConfirmed', 'noDecisionNow'], 'no-change': ['noChange', 'noDecisionNow'],
    }
    function RecoveryNote({ recovery, t }) {
      const labels = { comparing:'compareBase', 'baseline-failed':'sharedFailure', 'baseline-unavailable':'unavailableBase', 'check-unavailable':'unavailableCheck',
        regression:'isolatedFailure', 'review-network':'retryReview', 'writer-network':'retryWriter', 'remote-read':'retryRemote', 'verification-timeout':'retryCheck' }
      const hints = { 'rule-mismatch':'ruleHint', 'baseline-defect':'baseHint', environment:'environmentHint' }
      if (!recovery || !Object.hasOwn(labels, recovery.kind)) return null
      const { kind, check, at, advice } = recovery
      return h('p', null, typeof check === 'string' && h('code', null, check), ' ',
        t(labels[kind], { time: Number.isSafeInteger(at) ? new Date(at).toLocaleTimeString() : '—' }),
        kind === 'baseline-failed' && Object.hasOwn(hints, advice) && ` ${t(hints[advice])}`)
    }
    function WorkflowSummary({ summary, recovery, readOnly, t }) {
      if (!summary || !Object.hasOwn(workflowStages, summary.state)) return null
      const [stage, next] = workflowStages[summary.state], candidate = fullSha(summary.candidateSha)
      const target = recordedText(summary.target), merged = summary.state === 'merged' && candidate && !!target && fullSha(summary.mergedSha)
      const check = candidate && summary.verification === 'passed' ? 'passed' : candidate && summary.verification === 'failed' ? 'testFailed' : 'unconfirmed'
      const title = summary.state === 'merged' && !merged ? 'mergeUnconfirmed' : stage
      const action = ['review', 'policy'].includes(summary.state) && readOnly ? 'readOnly' : next
      const fact = (label, value) => h('div', null, h('dt', null, t(label)), h('dd', null, value))
      const commit = sha => h('code', { title: sha }, sha.slice(0, 12))
      return h('section', { className: 'dc-workflow', 'data-state': summary.state, 'aria-label': t('currentStage') },
        h('div', { className: 'dc-controls' }, h('h3', null, t(title), ' · ', t(action)),
          Number.isSafeInteger(summary.attempt) && summary.attempt > 0 && h('small', null, t('runNumber', { number: summary.attempt }))),
        h('dl', null, fact('candidateCommit', candidate ? commit(summary.candidateSha) : t('unavailable')),
          fact('independentCheck', t(check)),
          fact('target', h('span', null, target || t('unavailable'), ' · ', merged ? commit(summary.mergedSha) : t('mergeUnconfirmed')))),
        h(RecoveryNote, { recovery, t }),
        candidate && summary.approved === true && h('p', null, t('candidateApproved')))
    }

    function ReviewChecks({ row, reasons, t, repositories, disabled }) {
      const fact = (key, value) => h('div', null, h('dt', null, t(key)), h('dd', null, value))
      const test = value => t(value === 'failed' ? 'testFailed' : value)
      return h('details', null, h('summary', null, t('technicalDetails')), h('div', { className: 'dc-checks dc-stack' },
        h('dl', null, fact('target', row.branch ? `${row.branch} → ${row.target}` : row.target), fact('agentTest', test(row.agentTest)),
          !row.workflowSummary && fact('verification', [test(row.verification), row.verificationSha].filter(Boolean).join(' · ')),
          row.solverCiStatus === 'not-required' && fact('remoteCi', t('ciNotRequired')), row.hasCommits && fact('reviewed', row.headSha),
          row.baseSha && fact('baseCommit', row.baseSha)),
        row.canDiff && h(DiffPreview, { row, t, repositories, disabled }),
        !row.hasCommits && h('p', null, t('noCommit')), reasons.length > 0 && h('div', null, h('strong', null, t('moreReasons')), h('ul', null, reasons.map((s, i) => h('li', { key: i }, s))))))
    }

    const cardKey = row => `${row.repo}#${row.number}`
    const issueRow = (rec, repo) => ({ ...rec.review, workflowSummary: rec.workflowSummary, unavailableReason: rec.review?.unavailableReason ?? rec.unavailableReason, solverWait: rec.solverWait, solverCiStatus: rec.solverCiStatus, repo: rec.repo ?? repo, number: rec.number, revision: rec.revision, phase: rec.review?.phase ?? rec.phase,
      canAnalyzeWorktree: rec.canAnalyzeWorktree === true && attemptRevision.test(rec.revision),
      canRedispatch: rec.canRedispatch === true && rec.phase === 'needs-decision' && !rec.review && !rec.sessionId && attemptRevision.test(rec.revision),
      canResetRerun: rec.canResetRerun === true && ['needs-decision', 'failed'].includes(rec.phase) && !rec.review?.remoteCandidate && !rec.review?.approvalStage && attemptRevision.test(rec.revision) })
    const dispatchActions = {
      redispatch: { field: 'canRedispatch', label: 'redispatch', hint: 'redispatchHint', pending: 'redispatching', accepted: 'redispatchAccepted', queued: 'redispatchQueued' },
      'retry-failed': { field: 'canRetryFailed', pending: 'changesSubmitting', accepted: 'changesSent', queued: 'changesQueued' },
      'reset-rerun': { field: 'canResetRerun', label: 'resetRerun', hint: 'resetRerunHint', pending: 'resetRerunning', accepted: 'resetRerunAccepted', queued: 'resetRerunQueued' },
    }
    const ownerDispatchQueued = rec => rec.phase === 'queued' &&
      Object.hasOwn(dispatchActions, rec.queuedDispatchAction)
    function reconcileRemote(current, records, repo) {
      if (!current) return null
      const rec = records.find(r => (r.repo ?? repo) === current.row.repo && r.number === current.row.number)
      if (!rec) return null
      const row = issueRow(rec, repo), previous = current.preview ?? current.previous
      // A sealed local decision never uses remote pins. Keep the invalidation in
      // case a legacy instruction draft becomes writable again later.
      if (!row.canRemote && !previous && !current.loading && !current.error) return null
      if (localReviewOnly(row)) return { row, previous, error: 'remoteChanged' }
      if (!row.canRemote || ['revision', 'headSha', 'target', 'phase', 'canInstruct', 'remoteCandidate', 'mergeMode'].some(k => row[k] !== current.row[k])) return { row, previous, error: 'remoteChanged' }
      return current
    }

    // A collapsed preview still binds the pair the owner saw. A stale or failed
    // read must not silently turn a pinned instruction into an unpinned one.
    function createRemoteReview(service, onChange) {
      let views = {}; const reads = new Map()
      const put = (key, view) => { views = { ...views }; if (view) views[key] = view; else delete views[key]; onChange(views) }
      const stop = key => { reads.get(key)?.abort(); reads.delete(key) }
      return {
        async open(row) {
          if (!row.canRemote || localReviewOnly(row)) return
          const key = cardKey(row), previous = views[key]?.preview ?? views[key]?.previous
          stop(key); const ctl = new AbortController(); reads.set(key, ctl); put(key, { row, previous, loading: true })
          try {
            const preview = await service.remoteDiff(row, ctl.signal)
            if (!ctl.signal.aborted) put(key, { row, preview, ...(previous && (previous.headSha !== preview.headSha || previous.baseSha !== preview.baseSha) && { notice: 'remoteChanged' }) })
          } catch (err) {
            if (!ctl.signal.aborted) put(key, { row, previous, error: err.feedbackKey ?? (err.status === 403 ? 'localOnly' : err.status === 404 ? 'repoGone' : 'remoteReadFailed') })
          } finally { if (reads.get(key) === ctl) reads.delete(key) }
        },
        refresh(records, repo) {
          for (const [key, current] of Object.entries(views)) {
            // Pagination alone does not invalidate an issue's preview.
            if (!records.some(r => cardKey({ ...r, repo: r.repo ?? repo }) === key)) continue
            const next = reconcileRemote(current, records, repo)
            if (next !== current) { stop(key); put(key, next) }
          }
        },
        collapse(row) { const key = cardKey(row), view = views[key]; if (view?.preview) put(key, { ...view, collapsed: true }) },
        returnLocal(row, view) {
          if (views[cardKey(row)] === view && view?.error === 'remoteEmpty' && !view.previous && !row.remoteCandidate) put(cardKey(row), null)
        },
        matches(row, view) { return views[cardKey(row)] === view && (!view || !!view.preview) },
        invalidate(row) { const key = cardKey(row); stop(key); put(key, { row, previous: views[key]?.preview ?? views[key]?.previous, error: 'remoteChanged' }) },
        clear(row) { const key = cardKey(row); stop(key); put(key, null) },
        dispose() { for (const ctl of reads.values()) ctl.abort(); reads.clear(); views = {} },
      }
    }

    function RemoteReview({ view, row, t, disabled, open, collapse, returnLocal }) {
      const p = !view?.collapsed && view?.preview
      return h('section', { className: 'dc-stack', 'aria-label': t('remoteTitle') },
        h('div', { className: 'dc-controls' }, h(Button, { disabled: disabled || view?.loading, 'aria-expanded': !!p, onClick: () => open(row) }, t(view?.loading ? 'remoteLoading' : view ? 'remoteReload' : 'remoteView')),
          p && h(Button, { disabled, onClick: () => collapse(row) }, t('remoteClose')),
          view?.error === 'remoteEmpty' && !view.previous && !row.remoteCandidate && h(Button, { disabled, onClick: () => returnLocal(row, view) }, t('returnLocal'))),
        (view?.error || view?.notice) && h('p', { className: 'dc-alert', role: 'alert' }, t(view.error || view.notice)),
        p && h('div', { className: 'dc-stack' }, h('h3', null, t('remoteTitle')), h('dl', null,
          ...[['remoteHead', p.branch, p.headSha], ['remoteBase', p.baseBranch, p.baseSha], ['remoteAhead', p.commitsAhead]].map(([label, value, sha]) =>
            h('div', { key: label }, h('dt', null, t(label)), h('dd', null, value, sha && h('code', null, ' · ', sha))))),
          h('p', { className: 'dc-caption' }, t('remoteUnchecked')),
          h('pre', { className: 'dc-remote-diff', tabIndex: 0 }, p.text || t('noDiff')), p.truncated && h('small', null, t('partialDiff')),
          h('small', null, t('pinnedPreview'))))
    }

    const issueDraftKey = row => `${localBinding(row)}:${localReviewOnly(row)}`
    const historyKey = (row, id) => `${cardKey(row)}:${row.revision}:${id}`
    const attemptRevision = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
    async function readSessionHistory({ repo, number, revision }, sessionId, signal) {
      const response = await fetch('/api/dk-dsh-chronos/issue-session-history', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'x-dk-chronos': '1' }, body: JSON.stringify({ repo, number, revision }),
      })
      if (!response.ok) throw Object.assign(new Error('Could not read session history'), { status: response.status })
      const data = await response.json()
      if (data?.repo !== repo || data.number !== number || data.revision !== revision || data.sessionId !== sessionId || typeof data.partial !== 'boolean'
        || !Array.isArray(data.messages) || data.messages.length > 30 || !data.messages.every(m =>
          ['user', 'assistant'].includes(m?.role) && typeof m.text === 'string' && m.text.length > 0 && m.text.length <= 3000)
        || data.messages.reduce((size, m) => size + m.text.length, 0) > 24000) throw new Error('Invalid session history')
      return data
    }

    async function requestAnalysisWorkspace({ repo, number, revision }, signal) {
      const response = await fetch('/api/dk-dsh-chronos/analysis-workspace', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'x-dk-chronos': '1' }, body: JSON.stringify({ repo, number, revision }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw Object.assign(new Error(typeof data?.error === 'string' ? data.error : 'Could not open an analysis workspace'), { status: response.status })
      if (data?.repo !== repo || data.number !== number || data.revision !== revision
        || typeof data.workspaceId !== 'string' || !data.workspaceId
        || typeof data.prompt !== 'string' || !data.prompt) throw new Error('Invalid analysis workspace response')
      return data
    }

    function waitForWorkspace(workspaceCatalog, workspaceId, signal, timeoutMs = 4000) {
      if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'))
      const list = workspaceCatalog?.list
      const has = () => !!list?.getSnapshot?.()?.items?.some(item => item.workspaceId === workspaceId)
      if (!list || typeof list.subscribe !== 'function' || has()) return Promise.resolve()
      return new Promise((resolve, reject) => {
        let done = false, timer, unsub
        const cleanup = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          if (typeof unsub === 'function') unsub()
        }
        const finish = () => { if (!done) { done = true; cleanup(); resolve() } }
        const onAbort = () => { if (!done) { done = true; cleanup(); reject(signal.reason ?? new Error('Aborted')) } }
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(finish, timeoutMs)
        unsub = list.subscribe(() => { if (has()) finish() })
        if (has()) finish()
      })
    }

    function SessionHistoryPreview({ view, t, open, opening, disabled, failed, writerWarningId }) {
      return h('section', { className: 'dc-stack', 'aria-label': t('sessionHistoryTitle') },
        h('h3', null, t('sessionHistoryTitle')),
        view.loading && h('p', { role: 'status' }, t('readingSession')),
        view.error && h('p', { className: 'dc-alert', role: 'alert' }, t(view.error)),
        view.data && (view.data.messages.length ? h('div', { className: 'dc-stack', tabIndex: 0, style: { maxHeight: '24rem', overflow: 'auto' }, 'aria-label': t('sessionHistoryTitle') },
          view.data.messages.map(({ role, text }, i) => h('div', { key: i }, h('strong', null, t(role === 'user' ? 'sessionUser' : 'sessionAssistant')),
            h('p', { style: { whiteSpace: 'pre-wrap' } }, text)))) : h('p', { role: 'status' }, t('emptySessionHistory'))),
        view.data?.partial && h('p', { className: 'dc-caption' }, t('partialSessionHistory')),
        open && !view.loading && view.error !== 'sessionHistoryStale' && h('div', { className: 'dc-controls' },
          writerWarningId && h('small', { id: writerWarningId, className: 'dc-caption' }, t('interactiveSessionWarning')),
          h(Button, { disabled: opening || disabled, onClick: open, 'aria-describedby': writerWarningId }, t(opening ? 'openingSession' : 'openSession'), ' ↗')),
        failed && h('p', { className: 'dc-alert', role: 'alert' }, t('openSessionFailed')))
    }

    function IssueActionStatus({ statuses, t, offList }) {
      const messages = alert => statuses.filter(status => !!status.alert === alert)
        .map(status => {
          const hint = status.queuedDispatch && (status.refreshFailed ? 'queuedNotRefreshed' : offList && 'queuedOffList')
          return `${cardKey(status.row)} — ${t(status.key)}${hint ? ` ${t(hint)}` : ''}`
        }).join('\n')
      return h('div', { className: 'dc-action-status' },
        h('p', { className: 'dc-status', role: 'status' }, messages(false)),
        h('p', { className: 'dc-alert', role: 'alert' }, messages(true)))
    }

    function FeedbackNotice({row,t,editable}) {
      if (!row.pendingFeedback && !row.feedbackSynced) return null
      return h('p', {className:'dc-caption'}, row.pendingFeedback
        ? `${t('feedbackPending')} (${row.pendingFeedback})${editable ? ` · ${t('feedbackContinue')}` : ''}` : t('feedbackSynced'))
    }

    function IssueRecords({ records, repo, t, repositories, openSession, sessionOpening, sessionError, history, toggleHistory, watcherHandover, filtered, ...controls }) {
      if (!records.length) return h('p', { className: 'dc-caption', role: 'status' }, t(filtered ? 'noMatchingIssues' : 'noActivity'))
      return h('ul', { className: 'dc-list' }, records.map(rec => {
        const r = rec.review, row = issueRow(rec, repo), key = cardKey(row)
        const draft = controls.drafts[issueDraftKey(row)]?.note
        const action = controls.actions[key]
        const localOnly = localReviewOnly(row), remote = localOnly ? undefined : controls.remote[key]
        const decision = !watcherHandover && pageApprovable(row), changesOnly = !watcherHandover && canRequestChanges(row)
        const dispatch = row.canResetRerun ? 'reset-rerun' : row.canRedispatch ? 'redispatch' : null
        const restart = dispatchActions[dispatch]
        const sessionKey = historyKey(row, rec.sessionId), view = history[sessionKey]
        const aKey = `analysis:${cardKey(row)}:${row.revision}`
        const canPreview = !!rec.sessionId && attemptRevision.test(row.revision)
        const warningId = localOnly ? undefined : `chronos-writer-${encodeURIComponent(sessionKey)}`
        const disabled = controls.disabled || !!(action?.pending || action?.needsRefresh)
        const remoteOnly = !localOnly && (remote || r?.remoteCandidate === true)
        const primaryReason = r?.reasons.find(recordedText) || rec.reason || ''
        const feature = !remoteOnly && isFeatureReview(row, rec.attentionKind)
        const ownerQueued = ownerDispatchQueued(rec), waiting = !ownerQueued && row.phase === 'queued' && rec.dispatchWait
        return h('li', { key: localBinding(row), className: 'dc-card dc-issue-card' },
          h('div', { className: 'dc-identity' }, h('span', null, `${row.repo} · #${row.number}`),
            h('span', { className: 'dc-badge', 'data-phase': row.phase }, t(ownerQueued ? 'phaseQueued' : waiting ? 'dispatchWaiting' : issuePhaseKey(row.phase, rec.solverWait, rec.attentionKind)))),
          h('h2', null, rec.title || t('untitled')),
          h(FeedbackNotice, {row:rec,t,editable:changesOnly && !row.canResetRerun}),
          h(IssueActionStatus, { statuses: action ? [action] : [], t }),
          h(WorkflowSummary, { summary: rec.workflowSummary, recovery: rec.recovery, readOnly: watcherHandover || !!row.unavailableReason, t }),
          ownerQueued && h('p', { className: 'dc-caption' }, t('ownerDispatchWait')),
          waiting && h('p', { className: 'dc-caption' }, t(waiting === 'checking' ? 'dispatchChecking' : (waiting === 'git_read_unavailable' || modeReasons.has(waiting)) ? waiting : 'probe_failed')),
          feature ? h(FunctionalChange, { row, kind: rec.attentionKind, waitingReason: primaryReason, t })
            : !ownerQueued && primaryReason && h('div', { className: 'dc-caption' }, h(DecisionReason, { reason: primaryReason, t })),
          !watcherHandover && (restart ? h('div', { className: 'dc-controls' },
            h(Button, { primary: true, disabled: disabled || (dispatch !== 'reset-rerun' && !!draft), onClick: () => controls.dispatch(row, dispatch),
              'aria-describedby': `chronos-${dispatch}-${row.revision}` }, t(restart.label)),
            h('small', { id: `chronos-${dispatch}-${row.revision}`, className: 'dc-caption' }, t(restart.hint)))
            : !decision && !changesOnly && !canRetryFailed(row) && !r?.canInstruct && (feature || row.unavailableReason) && h(NoLocalDecision, { row, t })),
          !watcherHandover && canRetryFailed(row) && h('div', { className: 'dc-controls' },
            h(Button, { disabled: disabled || !!draft, onClick: () => controls.dispatch(row, 'retry-failed'),
              'aria-describedby': `chronos-rerun-${row.revision}` }, t('rerunFailed')),
            h('small', { id: `chronos-rerun-${row.revision}`, className: 'dc-caption' }, t('rerunFailedHint'))),
          rec.solverStash && h('p', { className: 'dc-caption' }, t('stashKept', { ref: rec.solverStash.sha || rec.solverStash.ref })),
          decision && h(ApprovalDecision, { row, t, disabled: disabled || !!draft, approve: () => controls.approve(row) }),
          !localOnly && r?.canRemote && h(RemoteReview, { row, t, view: remote, disabled: controls.disabled || !!action?.pending,
            open: controls.openRemote, collapse: controls.collapse, returnLocal: controls.returnLocal }),
          !r?.canRemote && remote?.error && h('p', { className: 'dc-alert', role: 'alert' }, t(remote.error)),
          row.phase === 'reconciling' && h('p', { role: 'status' }, t('mergeHeld')),
          !watcherHandover && !row.canResetRerun && (changesOnly || (!localOnly && r?.canInstruct)) && h(InstructionForm, { t, changesOnly, needsAnswer: rec.solverWait === 'needs-input', note: draft, disabled,
            canSend: !remote || !!remote.preview, change: note => controls.change(row, note), discard: () => controls.discard(row),
            submit: note => controls.submit(row, note, remote) }),
          rec.merge && h('p', null, `${t('merged')} · ${t(rec.merge.trigger)} · ${rec.merge.target} · ${rec.merge.sha}`),
          h('div', { className: 'dc-support' },
            !remoteOnly && r && h(ReviewChecks, { row, t, repositories, disabled: controls.disabled,
              reasons: r.reasons.filter(s => s !== ((feature && recordedText(row.functionalChange?.reason)) || primaryReason)) }),
            !remoteOnly && r?.summary && h(Report, { review: r, t }),
            row.canAnalyzeWorktree && controls.analyzeIssue && h(Button, { disabled: disabled || !!sessionOpening || !!draft,
              onClick: () => controls.analyzeIssue(row) }, t(sessionOpening === aKey ? 'openingAnalysis' : 'analyzeWorktree'), ' ↗'),
            canPreview && h(Button, { 'aria-expanded': !!view, disabled: controls.disabled,
              onClick: () => toggleHistory(row, rec.sessionId, !!view) }, t(view ? 'hideSession' : 'previewSession')),
            rec.sessionId && !canPreview && h('span', null, t('sessionHistoryUnbound')),
            filtered && !rec.sessionId && h('span', null, t('noSession')),
            rec.issueUrl && h('a', { className: 'dc-link', href: rec.issueUrl, target: '_blank', rel: 'noopener noreferrer' }, t('viewIssue'), ' ↗'),
            recordedTime(rec.updatedAt) && h('time', { dateTime: rec.updatedAt }, new Date(rec.updatedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })), rec.author && h('span', null, rec.author)),
          controls.analysisError?.key === aKey && h('p', { className: 'dc-alert', role: 'alert' }, t(controls.analysisError.message)),
          view && h(SessionHistoryPreview, { view, t, open: openSession && (() => openSession(row, rec.sessionId)),
            opening: sessionOpening === sessionKey, disabled: disabled || !!sessionOpening || !!draft,
            failed: sessionError === sessionKey, writerWarningId: warningId }))
      }))
    }

    // If the live card is gone or read-only after refresh, keep the owner's
    // draft available to copy without restoring any authority to submit it.
    function UnsentNotes({ notes, editable, t, label = key => key }) {
      return Object.entries(notes).filter(([key]) => !editable.has(key)).map(([key, note]) =>
        h('label', { key, className: 'dc-decision' }, `${label(key)} — ${t('savedForCopy')}`, h('textarea', { readOnly: true, value: note })))
    }

    function IssueHistory({ repo, group, repositories, t, openSession, startSession, sessionCatalog, workspaceCatalog, back }) {
      const [data, setData] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(true)
      const [sessionOpening, setSessionOpening] = useState(''), [sessionError, setSessionError] = useState(''), [analysisError, setAnalysisError] = useState(null), [history, setHistory] = useState({})
      const navigation = useRef(null), historyReads = useRef(new Map())
      const [drafts, setDrafts] = useState({}), draftState = useRef({})
      const [actions, setActions] = useState({}), actionState = useRef({}), writes = useRef(new Map())
      const [remote, setRemote] = useState({}), [remoteReview] = useState(() => createRemoteReview(repositories, setRemote))
      const heading = useRef(null), pending = useRef(null), page = useRef(1)
      const waitingForPrevious = useRef(false), latest = useRef(null)
      const findRecord = row => latest.current?.records.find(r => (r.repo ?? repo) === row.repo && r.number === row.number)
      // Old handlers must not authorize a row replaced by polling or paging.
      const currentDecision = row => {
        const rec = findRecord(row), current = rec && issueRow(rec, repo)
        return !latest.current?.watcherWaitingForPrevious && current && issueDraftKey(current) === issueDraftKey(row) ? current : null
      }
      const updateActions = useCallback(next => { actionState.current = next; setActions(next) }, [])
      const cancelNavigation = useCallback(() => {
        navigation.current?.ctl.abort(); navigation.current = null; setSessionOpening(''); setSessionError(''); setAnalysisError(null)
      }, [])
      const clearHistory = useCallback(() => {
        for (const ctl of historyReads.current.values()) ctl.abort()
        historyReads.current.clear(); setHistory({})
      }, [])
      const toggleHistory = async (row, id, open) => {
        const key = historyKey(row, id)
        historyReads.current.get(key)?.abort(); historyReads.current.delete(key)
        if (navigation.current?.key === key) cancelNavigation()
        const put = view => setHistory(prev => {
          const next = { ...prev }; if (view) next[key] = view; else delete next[key]; return next
        })
        if (open) { put(null); return }
        const ctl = new AbortController(); historyReads.current.set(key, ctl); put({ loading: true })
        try {
          const data = await readSessionHistory(row, id, ctl.signal)
          if (!ctl.signal.aborted) put({ data })
        } catch (err) {
          if (!ctl.signal.aborted) put({ error: err.status === 409 ? 'sessionHistoryStale' : 'sessionHistoryFailed' })
        } finally {
          if (historyReads.current.get(key) === ctl) historyReads.current.delete(key)
        }
      }
      const confirmLeave = () => (!writes.current.size || window.confirm(t('leavePending')))
        && (!Object.keys(draftState.current).length || window.confirm(t('discardNote')))
      const openOriginalSession = async (row, id) => {
        const key = historyKey(row, id), allowed = () => {
          const rec = findRecord(row)
          return rec?.sessionId === id && rec.revision === row.revision && !locked(cardKey(row)) && !draftState.current[issueDraftKey(row)]
        }
        if (navigation.current || !allowed() || !confirmLeave()) return
        const ctl = new AbortController(), attempt = { ctl, key, issue: cardKey(row) }; navigation.current = attempt
        setSessionOpening(key); setSessionError('')
        try {
          try { openSession(id) } catch (err) {
            const known = sessionCatalog?.list?.getSnapshot()?.byId
            if (!sessionCatalog?.refresh || !known || Object.hasOwn(known, id)) throw err
            await sessionCatalog.refresh()
            if (!ctl.signal.aborted && allowed()) openSession(id)
          }
        } catch {
          if (!ctl.signal.aborted) setSessionError(key)
        } finally {
          if (navigation.current === attempt) { navigation.current = null; setSessionOpening('') }
        }
      }
      const analysisKey = row => `analysis:${cardKey(row)}:${row.revision}`
      const analyzeIssue = async row => {
        const key = analysisKey(row), allowed = () => {
          const rec = findRecord(row), current = rec && issueRow(rec, repo)
          return current?.canAnalyzeWorktree === true && current.revision === row.revision && !locked(cardKey(row)) && !draftState.current[issueDraftKey(row)]
        }
        if (navigation.current || !startSession || !allowed() || !confirmLeave()) return
        const ctl = new AbortController(), attempt = { ctl, key, issue: cardKey(row) }; navigation.current = attempt
        setSessionOpening(key); setSessionError(''); setAnalysisError(null)
        try {
          const result = await requestAnalysisWorkspace(row, ctl.signal)
          await waitForWorkspace(workspaceCatalog, result.workspaceId, ctl.signal)
          if (!ctl.signal.aborted && allowed()) startSession(result.workspaceId, { prompt: result.prompt, whenDraftExists: 'keep' })
        } catch (err) {
          if (!ctl.signal.aborted) {
            const message = err.status === 403 ? 'localOnly' : [404, 409].includes(err.status) ? 'analyzeWorktreeStale' : 'analyzeWorktreeFailed'
            setAnalysisError({ key, message })
          }
        } finally {
          if (navigation.current === attempt) { navigation.current = null; setSessionOpening('') }
        }
      }
      const load = useCallback((number, reason = 'page') => {
        const interactive = reason === 'page' || reason === 'refresh'
        if (reason === 'poll' && pending.current) return
        // A post-action refresh must not supersede a page the owner selected.
        if (reason === 'action' && pending.current?.interactive) return pending.current.done.then(ok => {
          if (ok !== undefined) return load(page.current, 'action')
        })
        pending.current?.ctl.abort()
        const ctl = new AbortController(), read = { ctl, interactive }; pending.current = read
        const completed = actionState.current
        const settleActions = records => {
          const shown = records && new Map(records.map(rec => [cardKey(issueRow(rec, repo)), rec]))
          let next = actionState.current
          for (const [key, status] of Object.entries(completed)) {
            if (status !== next[key]) continue // A read started before a response cannot clear it.
            if (status.queuedDispatch) {
              const rec = shown?.get(key)
              if (rec && (!ownerDispatchQueued(rec) || rec.queuedDispatchAction !== status.queuedDispatch || rec.revision !== status.row.revision)) {
                next = { ...next }; delete next[key]
              } else if (shown && status.needsRefresh) next = { ...next, [key]: { ...status, needsRefresh: false, refreshFailed: false } }
              else if (!shown && status.needsRefresh && !status.refreshFailed) next = { ...next, [key]: { ...status, refreshFailed: true } }
            } else if (status.accepted && status.needsRefresh) {
              if (shown) next = { ...next, [key]: { ...status, key: status.accepted, needsRefresh: false } }
              else if (status.key !== 'acceptedNotRefreshed') next = { ...next, [key]: { ...status, key: 'acceptedNotRefreshed' } }
            }
            if (status.alert && reason === 'refresh' && shown?.has(key)) {
              next = { ...next }; delete next[key]
            }
          }
          if (next !== actionState.current) updateActions(next)
        }
        if (interactive) {
          if (number !== page.current) clearHistory()
          latest.current = null; cancelNavigation(); setBusy(true); setError('')
        }
        page.current = number
        read.done = (async () => {
          try {
            const result = group ? await repositories.sessions(repo, group.key, number, ctl.signal) : await repositories.issues(repo, number, ctl.signal)
            if (ctl.signal.aborted) return
            waitingForPrevious.current = result.watcherWaitingForPrevious === true && !result.records.some(rec => rec.review?.canInstruct || rec.review?.canDiff || rec.review?.canRemote)
            page.current = result.page; remoteReview.refresh(result.records, repo); latest.current = result; setData(result); setError('')
            settleActions(result.records)
            if (reason === 'page') heading.current?.focus()
            return true
          } catch (err) {
            if (ctl.signal.aborted) return
            settleActions(null)
            if (reason !== 'action' || err.status === 403 || err.status === 404) {
              latest.current = null
              // Keep a same-page snapshot visible on a transient failure, but don't authorize writes from it.
              if (reason === 'page' || err.status === 403 || err.status === 404) setData(null)
              if (!(reason === 'poll' && waitingForPrevious.current && (err.status === undefined || err.status >= 500))) {
                setError(err.status === 403 ? 'localOnly' : err.status === 404 ? 'repoGone' : 'reviewFailed')
              }
            }
            return false
          } finally {
            if (pending.current === read) { pending.current = null; if (interactive) setBusy(false) }
          }
        })()
        return read.done
      }, [repositories, repo, group, remoteReview, cancelNavigation, clearHistory, updateActions])
      useEffect(() => {
        void load(1)
        return () => {
          latest.current = null; pending.current?.ctl.abort(); pending.current = null; navigation.current?.ctl.abort(); navigation.current = null
          for (const ctl of writes.current.values()) ctl.abort()
          writes.current.clear()
          for (const ctl of historyReads.current.values()) ctl.abort()
          historyReads.current.clear(); remoteReview.dispose()
        }
      }, [load])
      useEffect(() => {
        if (!data || busy) return
        const refresh = () => { if (!document.hidden) void load(page.current, 'poll') }
        const warming = data.watcherWaitingForPrevious === true || awaitingEngine(data.records ?? [])
        const id = setInterval(refresh, warming ? STARTUP_POLL_MS : POLL_MS)
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        return () => {
          clearInterval(id)
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
        }
      }, [load, data, busy])
      const editDraft = (row, note) => {
        const key = issueDraftKey(row), next = { ...draftState.current }
        if (note) next[key] = { row, note }; else delete next[key]
        draftState.current = next; setDrafts(next)
      }
      const locked = key => writes.current.has(key) || actionState.current[key]?.needsRefresh
      const change = (row, note) => {
        const current = currentDecision(row), key = cardKey(row)
        if (!current || !editableNote(current) || locked(key)) return
        if (navigation.current?.issue === key) cancelNavigation()
        editDraft(row, note)
      }
      const run = async (row, action, send, accepted, { note, view, dispatch } = {}) => {
        const key = cardKey(row), ctl = new AbortController()
        let queuedDispatch
        writes.current.set(key, ctl)
        if (navigation.current?.issue === key) cancelNavigation()
        const feedback = (keyValue, extra) => updateActions({ ...actionState.current, [key]: { row, key: keyValue, ...extra } })
        feedback(action, { pending: true })
        try {
          const response = await send(ctl.signal)
          if (response?.queued === true) {
            queuedDispatch = dispatch
            accepted = dispatch ? dispatchActions[dispatch].queued : 'changesQueued'
          }
        } catch (err) {
          if (!ctl.signal.aborted) {
            if (note !== undefined && !draftState.current[issueDraftKey(row)]) editDraft(row, note)
            if (row.canRemote && err.feedbackKey !== 'reviewSessionInUse' && (view || ['remoteFeedbackConflict', 'remoteChanged'].includes(err.feedbackKey))) remoteReview.invalidate(row)
            feedback(err.feedbackKey ?? (err.status === 403 ? 'localOnly' : err.status === 404 ? 'repoGone' : err.status === 409
              ? dispatch ? 'redispatchRefused' : 'reviewStale' : 'reviewUncertain'), { alert: true, needsRefresh: true })
          }
          return
        } finally {
          if (writes.current.get(key) === ctl) writes.current.delete(key)
        }
        if (ctl.signal.aborted) return
        if (note !== undefined) { editDraft(row, ''); remoteReview.clear(row) }
        feedback(accepted, { accepted, queuedDispatch, needsRefresh: true })
        await load(page.current, 'action')
      }
      const submit = (row, note, view) => {
        const current = currentDecision(row), changesOnly = current && canRequestChanges(current)
        if (!current || locked(cardKey(row)) || !editableNote(current) || !note?.trim() || (changesOnly ? view : !remoteReview.matches(current, view))) return
        void run(current, changesOnly ? 'changesSubmitting' : 'instructionsSubmitting', signal => changesOnly
          ? repositories.requestChanges(current, note, signal) : repositories.instruct(current, note, signal, view?.preview), changesOnly ? 'changesSent' : 'submitted', { note, view })
      }
      const dispatch = (row, action) => {
        const current = currentDecision(row), restart = dispatchActions[action]
        if (!current?.[restart.field] || locked(cardKey(row)) || (action !== 'reset-rerun' && draftState.current[issueDraftKey(row)])) return
        if (action === 'retry-failed' && (!canRetryFailed(current) || !window.confirm(t('rerunFailedConfirm')))) return
        void run(current, restart.pending, signal => repositories.dispatch(action, current, signal), restart.accepted, { dispatch: action })
      }
      const approve = row => {
        const current = currentDecision(row)
        if (!current || !pageApprovable(current) || locked(cardKey(row)) || draftState.current[issueDraftKey(row)]) return
        void run(current, 'approvalSubmitting', signal => repositories.approve(current, signal), 'approvalSent')
      }
      const rows = data?.records.map(rec => issueRow(rec, repo)) ?? [], visible = new Set(rows.map(cardKey))
      return h('div', { className: 'dc-issues' },
        h('div', { className: 'dc-trail' }, h(Button, { onClick: () => { if (confirmLeave()) back() } }, '← ', t('backToRepos')), h('span', { 'aria-hidden': true }, '/'), repo ?? t('scopeAll')),
        h('div', { className: 'dc-issue-toolbar' }, h('h1', { ref: heading, tabIndex: -1 }, t(group?.label ?? 'issueHistory')),
          h(Button, { disabled: busy, onClick: () => load(page.current, 'refresh') }, t('refresh'))),
        h(IssueActionStatus, { statuses: Object.values(actions).filter(status => !visible.has(cardKey(status.row))), t, offList: true }),
        busy && h('p', { role: 'status' }, t('loadingReviews')), error && h('p', { className: 'dc-alert', role: 'alert' }, t(error)),
        data?.watcherWaitingForPrevious === true && h('p', { className: 'dc-status', role: 'status' }, t('watcherHandover')),
        data && h(IssueRecords, { records: data.records, repo, repositories, t, openSession: openSession && openOriginalSession,
          analyzeIssue: startSession && analyzeIssue, analysisError,
          sessionOpening, sessionError, history, toggleHistory, watcherHandover: data.watcherWaitingForPrevious === true, filtered: !!group,
          drafts, actions, discard: row => change(row, ''), submit, dispatch, approve, change, disabled: busy || !!error,
          remote, openRemote: remoteReview.open, collapse: remoteReview.collapse, returnLocal: remoteReview.returnLocal }),
        h(UnsentNotes, { t, notes: Object.fromEntries(Object.entries(drafts).map(([key, draft]) => [key, draft.note])),
          editable: new Set(data?.watcherWaitingForPrevious ? [] : rows.filter(row => !row.canResetRerun && editableNote(row)).map(issueDraftKey)),
          label: key => `${cardKey(drafts[key].row)} · ${drafts[key].row.revision.slice(0, 8)}` }),
        data?.pageCount > 1 && h('div', { className: 'dc-controls dc-pager' },
          h(Button, { disabled: busy || data.page === 1, onClick: () => load(data.page - 1) }, t('previous')),
          h('span', { role: 'status' }, t('pageOf', { page: String(data.page), pages: String(data.pageCount) })),
          h(Button, { disabled: busy || data.page === data.pageCount, onClick: () => load(data.page + 1) }, t('next'))))
    }

    // Backend reasons are stable codes, not displayable diagnostics or paths.
    const modeReasons = new Set(['host_unavailable', 'host_version', 'pstack_unavailable', 'preset_unavailable', 'runner_unavailable', 'model_unavailable', 'unsafe_paths', 'endpoint_unavailable', 'probe_failed'])
    const builtInModeLabels = new Map([['preset:standard', 'standardMode'], ['preset:ptc', 'ptcMode'],
      ['preset:minimal', 'minimalMode'], ['preset:cordis', 'creatorMode']])
    function ExecutionMode({ mode, revision, t, disabled, busy, submit, recheck }) {
      const [draft, setDraft] = useState(null)
      const selected = mode.options.find(row => row.id === mode.selected)
      // Do not silently rebase a choice onto a revision received by polling.
      const choice = (draft?.revision === revision && mode.options.find(row => row.id === draft.choice)) || selected
      const canSave = !disabled && choice?.available === true && choice !== selected
      const label = ({ id, name }) => name || (builtInModeLabels.has(id) ? t(builtInModeLabels.get(id)) : id === 'pstack' ? 'Pstack' : id.replace(/^preset:/, ''))
      const unavailable = row => modeReasons.has(row.reason) ? t('modeWithReason', { mode: label(row), reason: t(row.reason) })
        : t('modeUnavailable', { mode: label(row) })
      const readiness = mode.catalogUnavailable ? t('modeCatalogUnavailable') : mode.explicit && !selected.available ? unavailable(selected)
        : choice?.available ? t('modeReady', { mode: label(choice) }) : ''
      return h('section', { className: 'dc-settings', 'aria-labelledby': 'dc-execution-mode' },
        h('div', { className: 'dc-settings-head' }, h('h2', { id: 'dc-execution-mode' }, t('executionMode')),
          h('p', { className: 'dc-caption', id: 'dc-mode-scope' }, t('modeScope'))),
        h('div', { className: 'dc-settings-row' },
          h('select', { value: choice?.id ?? '', disabled, 'aria-labelledby': 'dc-execution-mode', 'aria-describedby': 'dc-mode-scope dc-mode-readiness',
            onChange: e => setDraft({ choice: e.target.value, revision }) },
            mode.options.map(row => h('option', { key: row.id, value: row.id, disabled: !row.available },
              row.available ? label(row) : unavailable(row)))),
          h(Button, { primary: true, disabled: !canSave,
            onClick: () => { if (canSave) submit(choice.id) } }, t('saveMode')),
          h(Button, { disabled: busy, onClick: recheck }, t('recheckMode'))),
        h('p', { className: 'dc-caption dc-settings-note', role: 'status', id: 'dc-mode-readiness' }, readiness),
        !mode.explicit && h('p', { className: 'dc-caption dc-settings-note' }, t('modeInherited')))
    }

    function RepositoryCard({ row, counts, health, t, open, disabled }) {
      const results = { passed:'passed', partial:'partialCheck', failed:'testFailed', unconfirmed:'checkStopped', unavailable:'unconfirmed' }
      const action = (name, className) => h(Button, {
        key: name, className, disabled, 'aria-label': `${t(name)} · ${row.repo}`, onClick: e => open(name, row, e.currentTarget),
      }, t(name))
      return h('li', { className: 'dc-card dc-repo' },
        h('div', { className: 'dc-repo-head' },
          h('div', { className: 'dc-repo-title' }, h('h3', null, row.repo),
            h('span', { className: 'dc-badge', 'data-enabled': row.enabled }, t(row.enabled ? 'enabled' : 'paused'))),
          h(Button, { className: 'dc-quiet dc-history', disabled, 'aria-label': `${t('issueHistory')} · ${row.repo}`,
            onClick: e => open('issueHistory', row, e.currentTarget) }, t('issueHistory'), h('span', { 'aria-hidden': true }, '↗'))),
        h(IssueCounts, { counts, t, scope: row.repo, disabled, onSelect: (group, button) => open('issueHistory', row, button, group) }),
        health && fullSha(health.baseSha) && Object.hasOwn(results, health.status) && Number.isSafeInteger(health.at) &&
          h('p', { className:'dc-caption' }, t('baseHealth'), ' · ', h('code', { title:health.baseSha }, health.baseSha.slice(0,12)),
            ' · ', t(results[health.status]), ' · ', new Date(health.at).toLocaleString()),
        h('div', { className: 'dc-controls dc-repo-actions' },
          action('edit', 'dc-quiet'), action(row.enabled ? 'pause' : 'enable', 'dc-quiet'), action('remove', 'dc-quiet dc-danger')))
    }

    function useModelCatalog(load, needed) {
      const [catalog, setCatalog] = useState(null), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0)
      useEffect(() => {
        if (!needed) return
        const ctl = new AbortController()
        load(ctl.signal).then(next => { if (!ctl.signal.aborted) setCatalog(next) }, () => { if (!ctl.signal.aborted) setFailed(true) })
        return () => ctl.abort()
      }, [load, needed, attempt])
      return { catalog, failed, refresh() { setCatalog(null); setFailed(false); setAttempt(n => n + 1) } }
    }

    function ModelFields({ catalog, selection, change, disabled, t }) {
      const route = catalog?.route(selection)
      const effort = selection?.reasoningEffort
      // Option values encode opaque IDs; do not split a route or confuse an
      // unsupported saved effort with the explicit “not specified” option.
      return h('div', { className: 'dc-stack' },
        h('label', null, t('modelRoute'), h('select', { required: true, disabled: disabled || !catalog?.routes.length, value: route ? routeKey(route) : '',
          onChange: e => { const next = catalog.routes.find(r => routeKey(r) === e.target.value); if (next) change({ provider: next.provider, model: next.model }) } },
        h('option', { value: '', disabled: true }, t('chooseModel')), catalog && Array.from(catalog.byProvider, ([provider, routes]) =>
          h('optgroup', { key: provider, label: provider }, routes.map(r => h('option', { key: routeKey(r), value: routeKey(r) }, routeLabel(r))))))),
        route && (route.efforts.length > 0 || effort !== undefined) && h('label', null, t('effort'), h('select', { disabled,
          value: effort === undefined ? 'null' : route.efforts.includes(effort) ? JSON.stringify(effort) : '',
          onChange: e => { const next = JSON.parse(e.target.value); change({ provider: route.provider, model: route.model, ...(next !== null && { reasoningEffort: next }) }) } },
        h('option', { value: '', disabled: true }, t('chooseEffort')), h('option', { value: 'null' }, t('noEffort')),
        route.efforts.map(id => h('option', { key: id, value: JSON.stringify(id) }, id)))))
    }

    function Editor({ view, t, busy, blocked, submit, cancel, feedback, repositories }) {
      const { action, row } = view
      const form = action === 'add' || action === 'edit'
      const [fields, setFields] = useState(row ? { ...row, maintainers: row.maintainers ?? [] }
        : { repo: '', path: '', baseBranch: 'main', mergeMode: 'pr', maintainers: [] })
      const needsModel = form || action === 'enable'
      const { catalog, failed, refresh } = useModelCatalog(repositories.models, needsModel)
      const selection = fields.modelSelection
      const valid = !needsModel || !!catalog?.supports(selection)
      const catalogStatus = !catalog ? (failed ? 'modelsFailed' : 'loadingModels') : !catalog.routes.length ? 'noModels' : catalog.partial ? 'partialModels' : ''
      const change = key => e => setFields({ ...fields, [key]: e.target.value })
      const first = useRef(null)
      useEffect(() => { first.current?.focus() }, [])
      const field = (key, props, hint) => h('label', null, t(key), h('input', {
        required: true, value: fields[key], onChange: change(key), disabled: busy || blocked, spellCheck: false, autoCapitalize: 'none', ...props,
      }), hint && h('small', null, t(hint)))
      const finish = e => {
        e.preventDefault()
        if (busy || blocked || !valid) return
        submit(action, form ? { ...fields, repo: fields.repo.trim(), path: fields.path.trim(), baseBranch: fields.baseBranch.trim() } : row)
      }
      return h('form', { className: 'dc-editor dc-card dc-stack', onSubmit: finish, onKeyDown: e => {
        if (e.key === 'Escape' && !busy && !e.defaultPrevented) { e.preventDefault(); cancel() }
      } },
      h('div', { className: 'dc-back' }, h(Button, { onClick: cancel, disabled: busy },
        h('span', { 'aria-hidden': true }, '← '), t('backToRepos'))),
      h('h2', { ref: form ? undefined : first, tabIndex: -1 }, t(action === 'add' ? 'add' : `${action}Title`, { repo: row?.repo })),
      h('p', { className: 'dc-caption' }, t(`${action}Hint`)),
      action === 'enable' && h('p', null, t(`${row.mergeMode}Hint`)),
      form && h('div', { className: 'dc-stack' },
        action === 'add' && field('repo', { ref: first, placeholder: 'owner/name', pattern: '[a-zA-Z0-9_.\\-]{1,100}/[a-zA-Z0-9_.\\-]{1,100}' }),
        field('path', { ref: action === 'edit' ? first : undefined }, 'pathHint'), field('baseBranch'),
        h('label', null, t('maintainers'), h('input', {
          type: 'text', value: (fields.maintainers ?? []).join(', '), disabled: busy || blocked, spellCheck: false, autoCapitalize: 'none',
          onChange: e => setFields({ ...fields, maintainers: e.target.value.split(',').map(login => login.trim()).filter(Boolean) }),
        }), h('small', null, t('maintainersHint'))),
        h('label', null, t('mergeMode'), h('select', { value: fields.mergeMode, onChange: change('mergeMode'), disabled: busy || blocked },
          ...modes.map(mode => h('option', { key: mode, value: mode }, t(mode)))), h('small', null, t(`${fields.mergeMode}Hint`)))),
      needsModel && h('div', { className: 'dc-stack' },
        form && h(ModelFields, { catalog, selection, t, disabled: busy || blocked, change: modelSelection => setFields({ ...fields, modelSelection }) }),
        h('dl', null, h('div', null, h('dt', null, t('nextModel')), h('dd', null, selection ? routeLabel(selection) : t('missingModel'))),
          selection && h('div', null, h('dt', null, t('effort')), h('dd', null, selection.reasoningEffort ?? t('noEffort')))),
        catalogStatus && h('p', { role: 'status' }, t(catalogStatus)),
        selection && catalog && !valid && h('p', { role: 'alert' }, t('staleModel')),
        action === 'edit' && row.enabled && !row.modelSelection && h('p', { className: 'dc-alert' }, t('legacyEnabled')),
        h('p', { className: 'dc-caption' }, t('modelBoundary')), form && h('p', { className: 'dc-caption' }, t('modelTiming')),
        h(Button, { onClick: refresh, disabled: busy || blocked || (!catalog && !failed) }, t('refreshModels'))),
      feedback,
      h('div', { className: 'dc-controls' }, h(Button, { onClick: cancel, disabled: busy }, t('cancel')),
        h(Button, { type: 'submit', primary: action !== 'remove', danger: action === 'remove', disabled: busy || blocked || !valid }, t(action === 'edit' ? 'save' : action))))
    }

    function approvableCandidate(row) {
      const flow = row?.workflowSummary
      // The summary never grants permission. Contradictory displayed evidence vetoes an otherwise valid decision.
      return (!flow || (['review', 'policy'].includes(flow.state) && flow.candidateSha === row.headSha && flow.target === row.target && flow.verification === 'passed'))
        && boundIssue(row) && row.phase === 'awaiting-approval' && ['publish', 'merge', 'publish-merge'].includes(row.approvalStage) && (row.approvalStage !== 'publish-merge' || row.target === 'main') && row.canInstruct === false
        && !row.remoteCandidate && row.hasCommits === true && fullSha(row.baseSha) && fullSha(row.headSha) && row.baseSha !== row.headSha
        && row.verification === 'passed' && row.verificationSha === row.headSha && row.branch === `fix/issue-${row.number}`
        && typeof row.target === 'string' && !!row.target.trim() && row.branch !== row.target
    }
    const boundIssue = row => typeof row?.repo === 'string' && !!row.repo && Number.isSafeInteger(row.number) && row.number > 0 && attemptRevision.test(row.revision)
    const localReviewOnly = row => row.approvalStage != null || row.canRequestChanges === true || row.canRetryFailed === true
    const canRetryFailed = row => row?.canRetryFailed === true && boundIssue(row) && ['failed', 'needs-decision'].includes(row.phase) && row.canInstruct === false && !row.remoteCandidate && !row.approvalStage
    const pageApprovable = row => row.canDiff === true && approvableCandidate(row)
    const canRequestChanges = row => row.canRequestChanges === true && boundIssue(row) && row.canInstruct === false && !row.remoteCandidate
      && ['awaiting-approval', 'needs-decision', 'failed', 'done'].includes(row.phase)
    const editableNote = row => canRequestChanges(row) || (!localReviewOnly(row) && row.canInstruct === true)
    const noteKey = row => canRequestChanges(row) ? `${cardKey(row)} · ${row.revision}` : cardKey(row)
    function approval(row) {
      if (!approvableCandidate(row)) throw new Error('Invalid candidate decision')
      const { repo, number, revision, headSha, baseSha, approvalStage } = row
      return { action: `approve-${approvalStage}`, repo, number, revision, headSha, baseSha }
    }
    function changeRequest(row, note) {
      if (!canRequestChanges(row) || typeof note !== 'string' || !note.trim() || note.length > 2000) throw new Error('Invalid change request')
      const { repo, number, revision } = row
      return { action: 'request-changes', repo, number, revision, note }
    }
    function ApprovalDecision({ row, t, disabled, approve }) {
      const [hint, label] = row.approvalStage === 'publish-merge' ? ['publishMergeHint', 'approvePublishMerge']
        : row.approvalStage === 'publish' ? ['publishHint', 'approvePublish'] : ['mergeHint', 'approveMerge']
      return h('div', { className: 'dc-stack' }, h('p', null, t(hint, { target: row.target })),
        h(Button, { disabled, primary: true, onClick: e => { if (!disabled && e?.nativeEvent?.isTrusted === true) approve() } }, t(label)))
    }

    function sessionReviews(sessionId) {
      async function post(action, signal) {
        const res = await fetch('/api/dk-dsh-chronos/reviews', { method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'x-dk-chronos': '1' }, body: JSON.stringify({ ...action, sessionId }) })
        const data = await res.json().catch(() => null)
        if (!res.ok) throw httpError(action.action, res.status, data)
        if (action.action === 'list' ? !(typeof data?.tracked === 'boolean' && Array.isArray(data.active) && Array.isArray(data.pending) && Array.isArray(data.merged)
          && (data.completed === undefined || (Array.isArray(data.completed) && data.completed.every(r => r?.phase === 'done' && r.workflowSummary?.state === 'no-change'))))
          : !(data?.ok === true && data.number === action.number && data.action === action.action)) throw new Error('Invalid review response')
        return data
      }
      return { list: signal => post({ action: 'list' }, signal), instruct: (row, note, signal) => post(instruction(row, note), signal),
        retryFailed: (row, signal) => post({action:'retry-failed', repo:row.repo, number:row.number, revision:row.revision}, signal),
        approve: async (row, signal) => post(approval(row), signal), requestChanges: async (row, note, signal) => post(changeRequest(row, note), signal) }
    }

    function ReviewCard({ row, t, disabled, note, change, submit, approve, retry, analyze, analyzing }) {
      const value = (label, text) => h('div', null, h('dt', null, t(label)), h('dd', null, text || t('unavailable')))
      const test = status => t(status === 'failed' ? 'testFailed' : status)
      const merge = !!row.trigger
      const header = h('div', { className: 'dc-controls' }, h('h3', null, `${row.repo} #${row.number} · ${row.title}`),
        h('span', { className: 'dc-badge', 'data-phase': row.phase }, t(merge ? row.trigger : issuePhaseKey(row.phase, row.solverWait, row.attentionKind))))
      const flow = [h(FeedbackNotice,{key:'feedback',row,t,editable:canRequestChanges(row)}),h(WorkflowSummary, { key:'flow', summary: row.workflowSummary, recovery: row.recovery, readOnly: !!row.unavailableReason, t })]
      if (row.phase === 'queued' || row.phase === 'working' || row.phase === 'done' && !merge) return h('li', { className: 'dc-card' }, header, flow,
        row.phase === 'done' && !!row.pendingFeedback && h('p',{className:'dc-caption'},t('feedbackHistory')),
        row.phase === 'done' && row.summary && h('p', null, conciseText(row.summary, 140)))
      const feature = !merge && isFeatureReview(row, row.attentionKind), decision = !merge && approvableCandidate(row), editable = !merge && editableNote(row)
      const reasons = Array.isArray(row.reasons) ? row.reasons.filter(recordedText) : []
      const reasonList = reasons.length > 0 && h('ul', null, reasons.map((s, i) => h('li', { key: i }, conciseText(s, 140))))
      const facts = h('dl', null, value('target', row.branch ? `${row.branch} → ${row.target || '—'}` : row.target), value('agentTest', test(row.agentTest)),
          !row.workflowSummary && value('verification', [test(row.verification), row.testCommand, row.verification !== 'not-run' && row.verificationSha].filter(Boolean).join(' · ')),
          row.solverCiStatus === 'not-required' && value('remoteCi', t('ciNotRequired')),
          row.requestedModel && value('requestedModel', modelLabel(row.requestedModel)),
          row.requestedModel && value('confirmedModel', row.confirmedModel ? modelLabel(row.confirmedModel) : t('unconfirmed')),
          row.baseSha && value('baseCommit', row.baseSha), value('reviewed', row.headSha), row.prNumber && h('div', null, h('dt', null, 'PR'), h('dd', null, row.prUrl ? h('a', { href: row.prUrl, target: '_blank', rel: 'noopener noreferrer' }, `#${row.prNumber}`) : `#${row.prNumber}`)),
          merge && value('basis', row.trigger === 'auto' ? [t(row.workflowSummary ? 'auto' : 'trustedFix'), row.author].filter(Boolean).join(' · ') : `${t('approvedBy')} · ${row.source === 'gui' ? t('localOwner') : row.actor || t('unavailable')}`),
          merge && value('finalCommit', row.sha), merge && recordedTime(row.at) && value('mergeTime', new Date(row.at).toLocaleString()))
      return h('li', { className: 'dc-card' }, header, flow,
        feature && h(FunctionalChange, { row, kind: row.attentionKind, waitingReason: reasons[0], t }),
        !feature && row.summary && h(DecisionReason, { reason: row.summary, t }), !feature && reasonList,
        !merge && (row.phase === 'reconciling' || !row.hasCommits) && h('p', { className: 'dc-caption' }, t(row.phase === 'reconciling' ? 'mergeHeld' : 'noCommit')),
        !merge && !editable && !decision && !canRetryFailed(row) && (feature || row.unavailableReason) && h(NoLocalDecision, { row, t }),
        !merge && canRetryFailed(row) && h('div', { className: 'dc-controls' },
          h(Button, { disabled: disabled || !!note, onClick: () => { if (!disabled && !note && window.confirm(t('rerunFailedConfirm'))) retry() } }, t('rerunFailed')),
          h('small', { className: 'dc-caption' }, t('rerunFailedHint'))),
        decision && h(ApprovalDecision, { row, t, disabled: disabled || !!note, approve }),
        editable && h(InstructionForm, { t, disabled, changesOnly: canRequestChanges(row), needsAnswer: row.solverWait === 'needs-input', note, change, submit, discard: () => change('') }),
        !merge && row.canAnalyzeWorktree && analyze && h('div', { className: 'dc-controls' },
          h(Button, { disabled: disabled || !!note || !!analyzing, onClick: () => analyze(row) },
            t(analyzing === `${row.repo}#${row.number}:${row.revision}` ? 'openingAnalysis' : 'analyzeWorktree'), ' ↗')),
        merge && !row.workflowSummary ? facts : h('details', null, h('summary', null, t('technicalDetails')), facts,
          feature && row.summary && h(Report, { review: { summary: row.summary }, t }),
          feature && reasonList,
          decision && h(DiffPreview, { row, t, repositories, disabled })))
    }

    function ReviewPanel({ t, reviews, startSession, workspaceCatalog }) {
      const [view, setView] = useState(null), [draft, setDraft] = useState(null), [busy, setBusy] = useState(true)
      const [feedback, setFeedback] = useState(''), [feedbackAlert, setFeedbackAlert] = useState(false), [blocked, setBlocked] = useState(false), [analyzing, setAnalyzing] = useState(''), [unsent, setUnsent] = useState({}), inflight = useRef(null), analyzeNav = useRef(null)
      const latest = useRef(null)
      const forget = row => setUnsent(prev => { const next = { ...prev }; delete next[noteKey(row)]; return next })
      const run = useCallback(async (intent, silent = false) => {
        if (inflight.current || (intent && !latest.current?.pending.includes(intent.row))) return
        const ctl = new AbortController(); inflight.current = ctl
        if (!silent) { setBusy(true); setFeedback(''); setFeedbackAlert(false) }
        let accepted = false, queued = false
        try {
          if (intent) {
            if (intent.approve) await reviews.approve(intent.row, ctl.signal)
            else if (intent.retry) queued = (await reviews.retryFailed(intent.row, ctl.signal))?.queued === true
            else if (canRequestChanges(intent.row)) queued = (await reviews.requestChanges(intent.row, intent.note, ctl.signal))?.queued === true
            else await reviews.instruct(intent.row, intent.note, ctl.signal)
            if (ctl.signal.aborted) return
            accepted = true; setDraft(null); forget(intent.row)
          }
          const snapshot = await reviews.list(ctl.signal)
          if (!ctl.signal.aborted) {
            latest.current = snapshot; setView(snapshot); setBlocked(false)
            if (intent) setFeedback(intent.approve ? 'approvalSent' : queued ? 'changesQueued' : (intent.retry || canRequestChanges(intent.row)) ? 'changesSent' : 'submitted'); else if (!silent) setFeedback('')
          }
        } catch (err) {
          if (!ctl.signal.aborted) {
            latest.current = null
            if (!accepted && intent?.note !== undefined) { setUnsent(prev => ({ ...prev, [noteKey(intent.row)]: intent.note })); setDraft(null) }
            setBlocked(true)
            setFeedback(accepted ? 'acceptedNotRefreshed' : err.feedbackKey ?? (err.status === 403 ? 'localOnly' : err.status === 409 ? 'reviewStale' : intent ? 'reviewUncertain' : err.status === 503 ? 'reviewPaused' : 'reviewFailed'))
          }
        } finally {
          if (inflight.current === ctl) { inflight.current = null; setBusy(false) }
        }
      }, [reviews])
      useEffect(() => { setView(null); setDraft(null); setUnsent({}); setFeedbackAlert(false); void run(); return () => { latest.current = null; inflight.current?.abort(); inflight.current = null; analyzeNav.current?.abort(); analyzeNav.current = null; setAnalyzing('') } }, [run])
      useEffect(() => {
        if (busy || draft || blocked) return
        const id = setInterval(() => { if (!document.hidden) void run(null, true) }, 15000)
        return () => clearInterval(id)
      }, [busy, draft, blocked, run])
      const analyze = async row => {
        const key = `${row.repo}#${row.number}:${row.revision}`
        if (analyzeNav.current || inflight.current || busy || blocked || draft || !startSession || row.canAnalyzeWorktree !== true || !latest.current?.pending.includes(row)) return
        const ctl = new AbortController()
        analyzeNav.current = ctl
        setAnalyzing(key); setFeedback(''); setFeedbackAlert(false)
        try {
          const data = await requestAnalysisWorkspace(row, ctl.signal)
          await waitForWorkspace(workspaceCatalog, data.workspaceId, ctl.signal)
          if (!ctl.signal.aborted) startSession(data.workspaceId, { prompt: data.prompt, whenDraftExists: 'keep' })
        } catch (err) {
          if (!ctl.signal.aborted) {
            setFeedbackAlert(true)
            setFeedback(err.status === 403 ? 'localOnly' : [404, 409].includes(err.status) ? 'analyzeWorktreeStale' : 'analyzeWorktreeFailed')
          }
        } finally {
          if (analyzeNav.current === ctl) { analyzeNav.current = null; setAnalyzing('') }
        }
      }
      const change = (row, note) => { if (!inflight.current && !blocked) { forget(row); setFeedback(''); setDraft(note ? { row, note } : null) } }
      const sameIssue = (a, b) => a && noteKey(a) === noteKey(b)
      const group = (key, rows = view[key]) => h(key === 'held' ? 'details' : 'section', { className: 'dc-stack',
        ...(key === 'held' && rows.some(row => isFeatureReview(row, row.attentionKind)) && { open: true }) },
        h(key === 'held' ? 'summary' : 'h2', null, `${t(key === 'active' ? 'phaseActive' : key === 'held' ? 'phaseHeld' : key === 'completed' ? 'noChange' : key)} · ${rows.length}`),
        rows.length ? h('ul', { className: 'dc-list' }, rows.map(row => h(ReviewCard, { key: localBinding(row), row, t,
          note: sameIssue(draft?.row, row) ? draft.note : unsent[noteKey(row)] ?? '', change: note => change(row, note),
          retry: () => run({ row, retry: true }), approve: () => run({ row, approve: true }), submit: note => run({ row, note }),
          analyze: startSession ? analyze : undefined, analyzing,
          disabled: busy || blocked || !!analyzing || (!!draft && !sameIssue(draft.row, row)) })))
          : h('p', { className: 'dc-caption' }, t(key === 'pending' ? 'noPending' : 'noMerged')))
      return h('section', { className: 'dk-chronos', 'aria-label': t('reviews') }, h('style', null, css), h('div', { className: 'dc-stack', style: { padding: '1rem' } },
        h('div', { className: 'dc-controls' }, h('h1', null, t('reviews')), h(Button, { disabled: busy || !!draft || !!analyzing, onClick: () => run() }, t('refresh'))),
        h('p', { className: 'dc-caption' }, t('reviewIntro')), h('p', { role: blocked || feedbackAlert ? 'alert' : 'status' }, feedback ? t(feedback) : busy && !view ? t('loadingReviews') : ''),
        h(UnsentNotes, { t, notes: unsent, editable: new Set(view?.pending.filter(editableNote).map(noteKey)) }),
        !view ? null : !view.tracked ? h('p', null, t('untracked')) : h('div', { className: 'dc-stack' }, view.active.length > 0 && group('active'), group('pending', view.pending.filter(r => r.attentionKind === 'major')),
          view.pending.some(r => r.attentionKind !== 'major') && group('held', view.pending.filter(r => r.attentionKind !== 'major')), group('merged'),
          view.completed?.length > 0 && group('completed'))))
    }

    function Panel({ t, repositories, openSession, startSession, sessionCatalog, workspaceCatalog }) {
      const [snapshot, setSnapshot] = useState(null)
      const [view, setView] = useState(null)
      const [busy, setBusy] = useState('loading')
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState('')
      const pending = useRef(null), origin = useRef(null), addButton = useRef(null), reloadButton = useRef(null), root = useRef(null)
      useEffect(() => { root.current?.scrollTo?.({ top: 0 }) }, [view])
      const run = useCallback(async (action, fields, revision, silent = false) => {
        // User actions take precedence over read-only polling, never over another write.
        if (pending.current) {
          if (silent || !pending.current.silent) return
          pending.current.ctl.abort()
        }
        const ctl = new AbortController()
        pending.current = { ctl, silent }
        const list = action === 'list', savingMode = action === 'set-mode'
        let changed = false, acknowledged = false
        if (!silent) { setBusy(list ? 'loading' : 'saving'); setNotice(''); setError(null) }
        try {
          let result = list ? await repositories.list(ctl.signal) : await repositories.save(action, fields, revision, ctl.signal)
          if (savingMode && !ctl.signal.aborted) {
            acknowledged = true
            result = await repositories.list(ctl.signal)
            if (!confirmsMode(result, fields.mode)) throw new Error('Unconfirmed execution mode')
          }
          if (!ctl.signal.aborted) {
            setSnapshot(result)
            changed = !list && !savingMode
            if (!silent) { setView(null); setNotice(list ? '' : savingMode ? 'modeSaved' : 'saved') }
          }
        } catch (e) {
          if (!ctl.signal.aborted && savingMode) {
            const access = e.status === 403 ? ownerAccessKey(e.code) : null
            const key = acknowledged || !e.status || e.status >= 500 ? 'modeUncertain' : access ?? (e.status === 403 ? 'localOnly' : 'modeRefused')
            setError({ key, reload: true })
          } else if (!ctl.signal.aborted && !silent) {
            const access = e.status === 403 ? ownerAccessKey(e.code) : null
            const key = access ?? (e.status === 403 ? 'localOnly' : e.status === 409 ? 'stale' : list ? 'failed' : !e.status || e.status >= 500 ? 'uncertain' : 'rejected')
            setError({ key, detail: e.status && !access && key !== 'stale' && key !== 'localOnly' ? e.message : '', reload: list || key !== 'rejected' })
          }
        } finally {
          if (pending.current?.ctl === ctl) { pending.current = null; setBusy('') }
        }
        // A settings mutation answers with settings only: follow it with one
        // silent list so the watcher strip and the per-repository counts show
        // the state the operation just produced instead of the previous one.
        if (changed && !ctl.signal.aborted) void run('list', undefined, undefined, true)
      }, [repositories])
      useEffect(() => {
        void run('list')
        return () => { pending.current?.ctl.abort(); pending.current = null }
      }, [run])
      // Poll while the list is idle. A window that was hidden while the state
      // changed refreshes as soon as it is visible again: showing the state
      // from before the switch is exactly the case a user reads as "stale".
      useEffect(() => {
        if (!snapshot || view || busy || error) return
        const refresh = () => { if (!document.hidden) void run('list', undefined, undefined, true) }
        // 'starting' covers both a fresh watcher and a handover from the previous one.
        const warming = snapshot.status?.phase === 'starting'
        const id = setInterval(refresh, warming ? STARTUP_POLL_MS : POLL_MS)
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        return () => {
          clearInterval(id)
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
        }
      }, [snapshot, view, busy, error, run])
      useEffect(() => {
        if (!view && origin.current) {
          const target = origin.current.isConnected && !origin.current.disabled ? origin.current : reloadButton.current ?? addButton.current
          target?.focus(); origin.current = null
        }
      }, [view])
      const open = (action, row, button, group) => {
        origin.current = button; setNotice(''); setError(null); setView({ action, row, group })
      }
      const cancel = () => {
        if (!error?.reload) setError(null)
        setView(null)
        // Coming back from the history or the editor should show the state the
        // visit just changed, not the snapshot from before it opened.
        void run('list', undefined, undefined, true)
      }
      const feedback = error && h('div', { className: 'dc-alert' }, h('p', { role: 'alert' }, t(error.key), error.detail ? ` ${error.detail}` : ''),
        error.reload && h('button', { type: 'button', ref: reloadButton, disabled: !!busy, onClick: () => run('list') }, t('retry')))
      const disabled = !!busy || !!error?.reload || !snapshot
      return h('section', { ref: root, className: 'dk-chronos', 'aria-label': t('title') }, h('style', null, css), h('div', { className: 'dc-page' },
        view?.action !== 'issueHistory' && h('h1', null, t('title')),
        view?.action !== 'issueHistory' && h('p', { className: 'dc-intro dc-caption' }, t('intro')),
        h('p', { className: 'dc-status', role: 'status' }, busy || notice ? t(busy || notice) : ''),
        h('div', { hidden: !!view },
          snapshot?.status && h(StatusStrip, { status: snapshot.status, repos: snapshot.repos, t, open, disabled }),
          h('div', { className: 'dc-bar' }, h('h2', null, t('repositories'), snapshot && ` · ${snapshot.repos.length}`),
            h('div', { className: 'dc-controls' },
              !error?.reload && h(Button, { disabled: !!busy, onClick: () => run('list') }, t('refresh')),
              h('button', { ref: addButton, type: 'button', className: 'dc-primary', disabled, onClick: e => open('add', null, e.currentTarget) }, t('add')))),
          !view && feedback,
          snapshot && (snapshot.repos.length ? h('ul', { className: 'dc-list dc-repositories' }, ...snapshot.repos.map(row => h(RepositoryCard, {
            key: row.repo, row, counts: snapshot.status?.repos[row.repo]?.counts, health: snapshot.status?.repos[row.repo]?.verificationHealth, disabled, open, t,
          })))
            : h('div', { className: 'dc-card dc-stack' }, h('h3', null, t('empty')), h('p', { className: 'dc-caption' }, t('emptyHint')))),
          !view && snapshot?.executionMode && h(ExecutionMode, { mode: snapshot.executionMode, revision: snapshot.revision, t, disabled,
            busy: !!busy, recheck: () => run('list'), submit: mode => run('set-mode', { mode }, snapshot.revision) })),
        view && (view.action === 'issueHistory'
          ? h(IssueHistory, { repo: view.row?.repo ?? null, group: view.group, repositories, t, openSession, startSession, sessionCatalog, workspaceCatalog, back: cancel })
          : h(Editor, { view, t, repositories, busy: !!busy, blocked: !!error?.reload, feedback, cancel, submit: (action, fields) => run(action, fields, snapshot.revision) }))))
    }

    return {
      name: ID,
      inject: ['locale', 'slots'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ID, messages), `${ID}: dictionaries`)
        const t = ctx.locale.bind(ID)
        registerChatApprovalDock(ctx, require('react'))
        // The workspace service owns session navigation; when it is not mounted
        // the link is simply not offered.
        const panelProps = () => {
          const workspace = ctx.get('uiWorkspace'), sessions = ctx.get('sessions')
          return { repositories, summarizeIssues, openSession: workspace?.openSession?.bind(workspace),
            startSession: workspace?.startSession?.bind(workspace), sessionCatalog: sessions, workspaceCatalog: ctx.get('workspaces') }
        }
        ctx.inject(['sidebarRightTabs'], right => {
          const id = `${ID}.reviews`, title = () => t('reviews')
          right.effect(() => right.sidebarRightTabs.register({ id, kind: id, title, guide: [{ id, title, order: 50, description: () => t('reviewIntro'), icon: Icon }] }), `${id}: tab`)
          right.slots.inject('sidebar.right.pane.tab', () => right.slots.register({ name: 'sidebar.right.pane.tab', key: id, locale: ID,
            inject: sessionId => {
              const workspace = ctx.get('uiWorkspace')
              return { reviews: sessionReviews(sessionId), startSession: workspace?.startSession?.bind(workspace), workspaceCatalog: ctx.get('workspaces') }
            } }, ReviewPanel))
        })
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID, locale: ID, inject: panelProps }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: ID, order: 30, locale: ID, label: () => t('title') }, Icon))
      },
    }
  },
})

// While the watcher is still coming up, actionable rows carry an explicit
// reason instead of decisions. Polling at the idle cadence makes the owner wait
// up to a full interval for a state the host already resolved.
const POLL_MS = 15000
const STARTUP_POLL_MS = 2500
const awaitingEngine = rows => rows.some(row => ['starting', 'handover'].includes(row?.unavailableReason)
  || ['starting', 'handover'].includes(row?.review?.unavailableReason))

function acceptedInstruction(data, number) {
  return data?.ok === true && data.action === 'instruction' && data.number === number
}

// The owner must explicitly choose the instruction action on this exact binding.
// Never subscribe to ordinary sends, interpret transcript text or post on draft changes.
function createChatApprovalInput(sessionId, post, publish) {
  const lifetime = new AbortController()
  let binding = null, reading = null, submitting = false, spent = null
  const valid = b => typeof b?.repo === 'string' && b.repo.length > 0 && Number.isSafeInteger(b.number) && b.number > 0
    && typeof b.revision === 'string' && b.revision.length > 0 && typeof b.target === 'string' && b.target.length > 0
  const same = (a, b) => a && b && ['repo', 'number', 'revision', 'target'].every(k => a[k] === b[k])
  return {
    dispose() { lifetime.abort(); reading?.abort(); binding = null },
    async refresh() {
      if (lifetime.signal.aborted || reading || submitting) return
      const check = reading = new AbortController()
      try {
        const next = (await post({ action: 'context', sessionId }, check.signal))?.binding
        if (check.signal.aborted || same(binding, next)) return
        if (!valid(next) || same(spent, next)) {
          if (binding) { binding = null; publish({ binding, note: 'changed' }) }
          return
        }
        binding = next; publish({ binding, note: '' })
      } catch {
        if (!check.signal.aborted && binding) { binding = null; publish({ binding, note: 'unavailable' }) }
      } finally { if (reading === check) reading = null }
    },
    async click(shown, e, draftForClick) {
      const native = e.nativeEvent
      if (!binding || shown !== binding || native?.isTrusted !== true || native.type !== 'click' || native.target !== e.currentTarget
        || native.button !== 0 || native.shiftKey || native.ctrlKey || native.altKey || native.metaKey) return
      const draft = draftForClick()
      if (!draft) return
      e.preventDefault(); e.stopPropagation()
      const { repo, number, revision } = spent = binding
      submitting = true; reading?.abort(); binding = null; publish({ binding, note: 'sending' })
      try {
        const res = await post({ action: 'instruction', sessionId, repo, number, revision, text: draft.text }, lifetime.signal)
        if (!lifetime.signal.aborted) {
          const accepted = acceptedInstruction(res, number)
          if (accepted) draft.clearIfUnchanged()
          publish({ binding, note: accepted ? 'accepted' : 'unknown' })
        }
      } catch (err) {
        const note = err?.status === 409 && err.code === 'REMOTE_FIX_CONFLICT' ? 'remoteConflict'
          : err?.status === 409 && err.code === 'CHRONOS_SESSION_IN_USE' ? 'sessionInUse'
          : err?.status === 403 ? 'denied' : err?.status === 503 ? 'unavailable' : [404, 409].includes(err?.status) ? 'changed' : 'unknown'
        if (!lifetime.signal.aborted) publish({ binding, note })
      } finally { submitting = false }
    },
  }
}

function registerChatApprovalDock(ctx, { createElement: h, useEffect, useRef, useState }) {
  const slot = 'conversation.input.dock', id = 'dk-dsh-chronos-chat-approval'
  const messages = {
    en: { label: 'Review instructions: {issue} → {target}', hint: 'Write your full instructions in the chat box (plain text, up to 2000 characters). Only Send instructions submits them for review. Normal chat does not.',
      send: 'Send instructions', sending: 'Sending instructions…', accepted: 'Instructions accepted. Check the issue for the outcome.',
      changed: 'The review changed. Check the issue before sending again.', remoteConflict: 'Open this issue in Chronos and view the remote changes before sending your instructions.', unknown: 'Receipt not confirmed. Check the issue; do not submit again.',
      sessionInUse: 'The original session already has a writer. Your draft was not sent. Copy it before leaving, then paste it into the Chronos issue card after write access is released.',
      denied: 'Use the signed-in owner window to submit instructions.', unavailable: 'Review instructions are unavailable. Check the issue in Chronos.' },
    zh: { label: '审批要求：{issue} → {target}', hint: '请在聊天框写下完整要求（纯文本，最多 2000 字）。只有「发送审批要求」会提交审批；普通聊天不会。',
      send: '发送审批要求', sending: '正在发送审批要求…', accepted: '审批要求已受理，请查看议题进展。', changed: '审核记录已变化，请核对议题后再发送。',
      sessionInUse: '原会话的写权正被占用，审批意见未发送。请先复制草稿，等写权释放后粘贴到 Chronos 议题卡提交。',
      remoteConflict: '请在 Chronos 打开此议题，查看远端改动后再发送审批要求。', unknown: '未能确认是否受理，请查看议题，不要重复发送。', denied: '仅已登录的所有者窗口可提交审批要求。', unavailable: '暂不能提交审批要求，请在 Chronos 查看议题。' },
  }
  ctx.effect(() => ctx.locale.register(id, messages), `${id}: dictionaries`)
  async function post(payload, signal) {
    const res = await fetch('/api/dk-dsh-chronos/chat-approval', {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'x-dk-chronos': '1' }, body: JSON.stringify(payload),
    })
    if (!res.ok) {
      const detail = res.status === 409 ? await res.json().catch(() => null) : null
      throw Object.assign(new Error('Review request refused.'), { status: res.status, code: detail?.code })
    }
    return res.json()
  }
  // SDK InputState.draft is the clipboard projection; quotes include their Markdown prefix.
  const plain = s => s?.phase === 'plain' && typeof s.draft === 'string' && s.draft.trim() && s.draft.length <= 2000 && !s.claim
    && Array.isArray(s.occurrences) && s.occurrences.length === 0 && Array.isArray(s.attachmentIds) && s.attachmentIds.length === 0
  function draftForClick(sessionId, displayed) {
    // A draftRev alone misses attachment/claim changes. Verify scope and the full
    // live snapshot at the actual click, and again before clearing after admission.
    function current() {
      const session = ctx.get('sessions')?.binding(sessionId)
      if (session?.sessionId !== sessionId) return null
      const facade = ctx.get('conversation')?.input.for(session.ctx)
      return facade?.state.getSnapshot() === displayed ? facade : null
    }
    try {
      if (!plain(displayed) || !current()) return null
      return { text: displayed.draft, clearIfUnchanged() { try { current()?.setDraft('') } catch { /* disposed session */ } } }
    } catch { return null }
  }
  function Input({ sessionId, t, useInput }) {
    const [view, setView] = useState(null), interaction = useRef(null)
    const draft = useInput(s => plain(s) ? s : null)
    useEffect(() => {
      const current = interaction.current = createChatApprovalInput(sessionId, post, setView)
      void current.refresh()
      // Only discovery is polled. An uncertain mutation is never replayed.
      const timer = setInterval(() => { if (!document.hidden) void current.refresh() }, 15000)
      return () => { clearInterval(timer); interaction.current = null; current.dispose() }
    }, [sessionId])
    if (!view?.binding && !view?.note) return null
    const b = view.binding
    return h('div', { style: { marginBlockEnd: '.4rem', padding: '.5rem .75rem', borderRadius: 'var(--dsw-radius-sm)',
      background: 'var(--dsw-alias-settings-card-fill)', color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere', fontSize: '13px' } },
      b && h('div', null, t('label', { issue: `${b.repo}#${b.number}`, target: b.target })),
      b && h('small', null, t('hint')),
      b && h('button', { type: 'button', disabled: !draft, onClick: e => { void interaction.current?.click(b, e, () => draftForClick(sessionId, draft)) } }, t('send')),
      view.note && h('span', { role: 'status' }, t(view.note)))
  }
  // Use only this slot's Session, never the active main Session, URL or log.
  function Dock({ sessionId, t, useInput }) { return sessionId ? h(Input, { key: sessionId, sessionId, t, useInput }) : null }
  ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id, order: 50, locale: id }, Dock))
}
})()
