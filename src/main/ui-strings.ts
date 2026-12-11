// 主进程侧界面文案(2026-10-30 双语;2026-12-11 五语):应用菜单/错误对话框/About/系统通知/看板兜底。
// 与渲染端词典(src/renderer/src/i18n)分居两进程——这里只有主进程直接出的那一小撮 UI 件。
import type { UiLanguage } from '@shared/types'
import { getUiLanguage } from './ui-language'

const ZH = {
  appName: '群岛',
  bootErrorTitle: '群岛启动遇到问题',
  about: '关于群岛',
  preferences: '偏好设置…',
  services: '服务',
  hideApp: '隐藏群岛',
  hideOthers: '隐藏其他',
  unhide: '全部显示',
  quit: '退出群岛',
  menuFile: '文件',
  closeWindow: '关闭窗口',
  menuEdit: '编辑',
  undo: '撤销',
  redo: '重做',
  cut: '剪切',
  copy: '复制',
  paste: '粘贴',
  selectAll: '全选',
  menuView: '显示',
  reload: '重新加载',
  devTools: '开发者工具',
  actualSize: '实际大小',
  zoomIn: '放大',
  zoomOut: '缩小',
  fullscreen: '全屏',
  menuWindow: '窗口',
  minimize: '最小化',
  zoom: '缩放',
  bringAllToFront: '全部置于前',
  approvalNotify: '{{name}} 请求审批',
  exportEmpty: '没有可导出的消息',
  exportSaveTitle: '保存导出的对话',
  exportWriteFailed: '未能保存导出的文件，请重试。',
  exportTooLarge: '导出内容过大(超过 50MB),请减少选中的图片。',
  postSaveQrTitle: '保存邀请函二维码',
  postSaveQrFailed: '未能保存二维码，请重试。',
  postCopyImageFailed: '复制图片失败,请重试',
  postInviteIslandChanged: '岛已切换，请重新生成邀请函。',
  postNotifyTitle: '群岛邮局',
  postNotifyBody: '{{name}} 来信了',
  pickMixedTitle: '选择要发给居民的文件或文件夹',
  pickFileTitle: '选择要发给居民的文件',
  pickFolderTitle: '选择要发给居民的文件夹',
  // 看板(2026-11-19 需求 - 看板):主进程发出的仅四条——收尾提示词默认值(prompt 档)、
  // 智能「完成之后」的合并收尾指令(smart 档,dsh mergePrompt 群岛化:经岛主点「完成」
  // 授权才用 git -C 越过工作树操作岛主仓库根)、未命名兜底、回合失败角标文案
  boardFinishPromptDefault: '请收尾这件事:简述结果、列出交付或产出、说明未尽事项与建议,然后停下。',
  boardFinishSmartPrompt:
    '请把「{{title}}」在任务分支上的改动合并回基点分支并收尾(Merge this branch back and clean up):\n' +
    '- 岛主仓库根:{{repoRoot}}(在你的工作树之外;本次收尾经岛主点「完成」明确授权,可用 git -C {{repoRoot}} 操作)\n' +
    '- 你的任务分支:{{branch}}(检出:{{worktree}});基点分支:{{base}}(起点 {{baseCommit}})\n' +
    '\n' +
    '1. 先把工作树里未提交的改动提交到任务分支;\n' +
    '2. 用 git -C {{repoRoot}} 确认 {{base}} 已检出、工作区干净;不干净就停下来告诉我,别强合;\n' +
    '3. git -C {{repoRoot}} merge --no-ff {{branch}};有冲突就停,把冲突文件告诉我,别强推、别 rebase;\n' +
    '4. 合并成功后跑一下相关的测试或自检;\n' +
    '5. 清理:git -C {{repoRoot}} worktree remove {{worktree}}(要求工作树干净,失败就说明并停下),再 git -C {{repoRoot}} branch -d {{branch}};最后移除的是你自己的工作目录,之后不必再跑命令;\n' +
    '6. 用一两句话汇报:合入了哪个分支、合并提交、分支是否已删、未尽事项。',
  boardCardUntitled: '未命名卡片',
  boardTurnFailed: '这一轮没有跑成,进会话看原因。',
  boardCardNotFound: '卡片不存在',
  boardCardLockedEdit: '卡片已经执行过,正文与工作目录不能再改;标题与指派不受限。',
  boardBotNotFound: '居民不存在',
  boardCardDoneCannotRun: '卡片已完成;先撤销完成,再重新执行。',
  boardCardStarting: '这张卡正在启动,稍候。',
  boardCardNeedAssignee: '先给卡片指派一位居民,才能执行。',
  boardCardDefaultThreadTitle: '看板卡片',
  boardCardThreadClosed: '这个任务会话已经结束;卡片保留,但不能再执行。',
  boardCardTurnRunning: '这一轮还在跑,等它结束再执行。',
  boardCardWorkdirNote: '看板卡的工作目录绑定没有通过:{{reason}}在卡片上重新执行,或点任务头部的工作目录标签重新绑定。',
  boardCardWorkdirFailed: '工作目录绑定没有通过:{{reason}}',
  boardCardAlreadyDone: '卡片已经是完成状态。',
  boardCardAlreadyFinishing: '这张卡正在收尾,稍候。',
  boardCardWaitTurnToFinish: '这一轮还在跑,等它结束再完成。',
  boardCardInterrupted: '上次执行没有跑起来(可能中途退出了应用),重新执行即可。'
} as const

export type UiStringKey = keyof typeof ZH
type Dict = Record<UiStringKey, string>

const ZH_TW: Dict = {
  appName: '群島',
  bootErrorTitle: '群島啟動遇到問題',
  about: '關於群島',
  preferences: '偏好設定…',
  services: '服務',
  hideApp: '隱藏群島',
  hideOthers: '隱藏其他',
  unhide: '全部顯示',
  quit: '結束群島',
  menuFile: '檔案',
  closeWindow: '關閉視窗',
  menuEdit: '編輯',
  undo: '復原',
  redo: '重做',
  cut: '剪下',
  copy: '複製',
  paste: '貼上',
  selectAll: '全選',
  menuView: '顯示',
  reload: '重新載入',
  devTools: '開發者工具',
  actualSize: '實際大小',
  zoomIn: '放大',
  zoomOut: '縮小',
  fullscreen: '全螢幕',
  menuWindow: '視窗',
  minimize: '最小化',
  zoom: '縮放',
  bringAllToFront: '全部移至最前',
  approvalNotify: '{{name}} 請求核准',
  exportEmpty: '沒有可匯出的訊息',
  exportSaveTitle: '儲存匯出的對話',
  exportWriteFailed: '無法儲存匯出的檔案，請重試。',
  exportTooLarge: '匯出內容過大（超過 50MB），請減少選取的圖片。',
  postSaveQrTitle: '儲存邀請函 QR 碼',
  postSaveQrFailed: '無法儲存 QR 碼，請重試。',
  postCopyImageFailed: '複製圖片失敗，請重試',
  postInviteIslandChanged: '島嶼已切換，請重新產生邀請函。',
  postNotifyTitle: '群島郵局',
  postNotifyBody: '{{name}} 來信了',
  pickMixedTitle: '選擇要傳送給居民的檔案或資料夾',
  pickFileTitle: '選擇要傳送給居民的檔案',
  pickFolderTitle: '選擇要傳送給居民的資料夾',
  boardFinishPromptDefault: '請收尾這件事：簡述結果、列出交付或產出、說明未竟事項與建議，然後停下。',
  boardFinishSmartPrompt:
    '請把「{{title}}」在任務分支上的改動合併回基準分支並收尾（Merge this branch back and clean up）：\n' +
    '- 島主倉庫根目錄：{{repoRoot}}（在你的工作樹之外；本次收尾經島主點「完成」明確授權，可用 git -C {{repoRoot}} 操作）\n' +
    '- 你的任務分支：{{branch}}（檢出：{{worktree}}）；基準分支：{{base}}（起點 {{baseCommit}}）\n' +
    '\n' +
    '1. 先把工作樹裡未提交的改動提交到任務分支；\n' +
    '2. 用 git -C {{repoRoot}} 確認 {{base}} 已檢出、工作區乾淨；不乾淨就停下來告訴我，別強合；\n' +
    '3. git -C {{repoRoot}} merge --no-ff {{branch}}；有衝突就停，把衝突檔案告訴我，別強推、別 rebase；\n' +
    '4. 合併成功後跑一下相關的測試或自檢；\n' +
    '5. 清理：git -C {{repoRoot}} worktree remove {{worktree}}（要求工作樹乾淨，失敗就說明並停下），再 git -C {{repoRoot}} branch -d {{branch}}；最後移除的是你自己的工作目錄，之後不必再執行命令；\n' +
    '6. 用一兩句話回報：合入了哪個分支、合併提交、分支是否已刪、未竟事項。',
  boardCardUntitled: '未命名卡片',
  boardTurnFailed: '這一輪沒有跑成，進會話看原因。',
  boardCardNotFound: '卡片不存在',
  boardCardLockedEdit: '卡片已經執行過，內文與工作目錄不能再改；標題與指派不受限。',
  boardBotNotFound: '居民不存在',
  boardCardDoneCannotRun: '卡片已完成；先撤銷完成，再重新執行。',
  boardCardStarting: '這張卡正在啟動，請稍候。',
  boardCardNeedAssignee: '先為卡片指派一位居民，才能執行。',
  boardCardDefaultThreadTitle: '看板卡片',
  boardCardThreadClosed: '這個任務會話已經結束；卡片保留，但不能再執行。',
  boardCardTurnRunning: '這一輪還在執行中，等它結束再執行。',
  boardCardWorkdirNote: '看板卡的工作目錄綁定未通過：{{reason}} 請在卡片上重新執行，或點選任務頂部的工作目錄標籤重新綁定。',
  boardCardWorkdirFailed: '工作目錄綁定未通過：{{reason}}',
  boardCardAlreadyDone: '卡片已經是完成狀態。',
  boardCardAlreadyFinishing: '這張卡正在收尾，請稍候。',
  boardCardWaitTurnToFinish: '這一輪還在執行中，等它結束再完成。',
  boardCardInterrupted: '上次執行未能啟動（可能中途結束了應用程式），重新執行即可。'
}

const EN: Dict = {
  appName: 'Archipelago',
  bootErrorTitle: 'Archipelago failed to start',
  about: 'About Archipelago',
  preferences: 'Preferences…',
  services: 'Services',
  hideApp: 'Hide Archipelago',
  hideOthers: 'Hide Others',
  unhide: 'Show All',
  quit: 'Quit Archipelago',
  menuFile: 'File',
  closeWindow: 'Close Window',
  menuEdit: 'Edit',
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select All',
  menuView: 'View',
  reload: 'Reload',
  devTools: 'Developer Tools',
  actualSize: 'Actual Size',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  fullscreen: 'Toggle Full Screen',
  menuWindow: 'Window',
  minimize: 'Minimize',
  zoom: 'Zoom',
  bringAllToFront: 'Bring All to Front',
  approvalNotify: '{{name}} needs your approval',
  exportEmpty: 'No messages to export',
  exportSaveTitle: 'Save exported conversation',
  exportWriteFailed: 'Could not save the exported file. Please try again.',
  exportTooLarge: 'The export is too large (over 50 MB). Please select fewer images.',
  postSaveQrTitle: 'Save invitation QR code',
  postSaveQrFailed: 'Could not save the QR code. Please try again.',
  postCopyImageFailed: 'Could not copy the image. Please try again.',
  postInviteIslandChanged: 'The island changed. Please create the invitation again.',
  postNotifyTitle: 'Archipelago Post',
  postNotifyBody: 'A letter from {{name}}',
  pickMixedTitle: 'Choose files or folders to send',
  pickFileTitle: 'Choose files to send',
  pickFolderTitle: 'Choose folders to send',
  boardFinishPromptDefault:
    'Please wrap this up: summarize the outcome, list what was delivered, note anything left over, then stop.',
  boardFinishSmartPrompt:
    'Please merge the changes of "{{title}}" from its task branch back into the base branch and wrap up (Merge this branch back and clean up):\n' +
    '- Owner repo root: {{repoRoot}} (outside your worktree; this wrap-up is authorized by the owner clicking done, use git -C {{repoRoot}})\n' +
    '- Your task branch: {{branch}} (checkout: {{worktree}}); base branch: {{base}} (from {{baseCommit}})\n' +
    '\n' +
    '1. Commit any uncommitted changes in your worktree to the task branch;\n' +
    '2. Use git -C {{repoRoot}} to confirm {{base}} is checked out and clean; if not, stop and tell me, do not force anything;\n' +
    '3. git -C {{repoRoot}} merge --no-ff {{branch}}; on conflicts stop and list the files, never force-push or rebase;\n' +
    '4. After merging, run relevant tests or self-checks;\n' +
    '5. Clean up: git -C {{repoRoot}} worktree remove {{worktree}} (requires a clean worktree; if it fails, stop and explain), then git -C {{repoRoot}} branch -d {{branch}}; this removes your own working directory, no more commands after it;\n' +
    '6. Report in a sentence or two: which branch it merged into, the merge commit, whether the branch was deleted, anything left over.',
  boardCardUntitled: 'Untitled card',
  boardTurnFailed: 'The last turn failed; open the session to see why.',
  boardCardNotFound: 'Card not found.',
  boardCardLockedEdit:
    'This card has already been run. Its body and working directory can no longer be edited; title and assignee can still be changed.',
  boardBotNotFound: 'Resident not found.',
  boardCardDoneCannotRun: 'This card is already done. Undo done before running it again.',
  boardCardStarting: 'This card is already starting. Please wait.',
  boardCardNeedAssignee: 'Assign a resident to this card before running it.',
  boardCardDefaultThreadTitle: 'Board card',
  boardCardThreadClosed: 'This task session has ended. The card is kept, but it can no longer be run.',
  boardCardTurnRunning: 'A turn is still running. Wait for it to finish before running again.',
  boardCardWorkdirNote:
    'Working directory binding for this board card did not succeed: {{reason}} Run the card again or click the working directory badge in the task header to rebind.',
  boardCardWorkdirFailed: 'Working directory binding failed: {{reason}}',
  boardCardAlreadyDone: 'This card is already marked as done.',
  boardCardAlreadyFinishing: 'This card is already wrapping up. Please wait.',
  boardCardWaitTurnToFinish: 'A turn is still running. Wait for it to finish before marking done.',
  boardCardInterrupted: 'The previous run did not start (the app may have exited mid-way). Run it again.'
}

const JA: Dict = {
  appName: 'Archipelago',
  bootErrorTitle: 'Archipelago を起動できませんでした',
  about: 'Archipelago について',
  preferences: '設定…',
  services: 'サービス',
  hideApp: 'Archipelago を隠す',
  hideOthers: 'ほかを隠す',
  unhide: 'すべてを表示',
  quit: 'Archipelago を終了',
  menuFile: 'ファイル',
  closeWindow: 'ウィンドウを閉じる',
  menuEdit: '編集',
  undo: '取り消す',
  redo: 'やり直す',
  cut: 'カット',
  copy: 'コピー',
  paste: 'ペースト',
  selectAll: 'すべてを選択',
  menuView: '表示',
  reload: '再読み込み',
  devTools: '開発者ツール',
  actualSize: '実際のサイズ',
  zoomIn: '拡大',
  zoomOut: '縮小',
  fullscreen: 'フルスクリーン切替',
  menuWindow: 'ウィンドウ',
  minimize: 'しまう',
  zoom: '拡大／縮小',
  bringAllToFront: 'すべてを手前に移動',
  approvalNotify: '{{name}} が承認を求めています',
  exportEmpty: '書き出すメッセージがありません',
  exportSaveTitle: '書き出した会話を保存',
  exportWriteFailed: '書き出したファイルを保存できませんでした。もう一度お試しください。',
  exportTooLarge: '書き出しサイズが大きすぎます（50MB 超）。選択する画像を減らしてください。',
  postSaveQrTitle: '招待状 QR コードを保存',
  postSaveQrFailed: 'QR コードを保存できませんでした。もう一度お試しください。',
  postCopyImageFailed: '画像をコピーできませんでした。もう一度お試しください。',
  postInviteIslandChanged: '島が切り替わりました。招待状を作り直してください。',
  postNotifyTitle: 'Archipelago 郵便局',
  postNotifyBody: '{{name}} から手紙が届きました',
  pickMixedTitle: '住民に送るファイルまたはフォルダを選択',
  pickFileTitle: '住民に送るファイルを選択',
  pickFolderTitle: '住民に送るフォルダを選択',
  boardFinishPromptDefault:
    'この件を締めくくってください。結果の要約、成果物の一覧、残課題や提案を簡潔にまとめて終了してください。',
  boardFinishSmartPrompt:
    '「{{title}}」のタスクブランチの変更をベースブランチへマージして後片付けしてください（Merge this branch back and clean up）：\n' +
    '- オーナーのリポジトリルート：{{repoRoot}}（worktree 外ですが、オーナーの「完了」操作により許可されています。git -C {{repoRoot}} を使用してください）\n' +
    '- タスクブランチ：{{branch}}（チェックアウト：{{worktree}}）；ベースブランチ：{{base}}（起点 {{baseCommit}}）\n' +
    '\n' +
    '1. worktree 内の未コミット変更をタスクブランチにコミットする；\n' +
    '2. git -C {{repoRoot}} で {{base}} がチェックアウトされ作業ツリーがクリーンであることを確認。汚れていれば強行せず報告して停止；\n' +
    '3. git -C {{repoRoot}} merge --no-ff {{branch}} を実行。コンフリクトがあれば停止して該当ファイルを報告（force-push や rebase 禁止）；\n' +
    '4. マージ後に関連テストやセルフチェックを実行する；\n' +
    '5. 後片付け：git -C {{repoRoot}} worktree remove {{worktree}}（クリーン必須、失敗したら理由を説明して停止）、続いて git -C {{repoRoot}} branch -d {{branch}}；自身の作業ディレクトリが消えるため以降のコマンドは不要；\n' +
    '6. マージ先ブランチ・マージコミット・ブランチ削除の有無・残課題を 1〜2 文で報告する。',
  boardCardUntitled: '無題のカード',
  boardTurnFailed: '直前のターンに失敗しました。スレッドを開いて原因を確認してください。',
  boardCardNotFound: 'カードが見つかりません。',
  boardCardLockedEdit: '実行済みのカードは本文と作業ディレクトリを変更できません（タイトルと担当者は変更可能です）。',
  boardBotNotFound: '住民が見つかりません。',
  boardCardDoneCannotRun: 'このカードは完了済みです。完了を取り消してから再実行してください。',
  boardCardStarting: 'このカードは起動中です。しばらくお待ちください。',
  boardCardNeedAssignee: '実行する前に担当する住民を割り当ててください。',
  boardCardDefaultThreadTitle: 'ボードカード',
  boardCardThreadClosed: 'このタスクスレッドは終了しています。カードは残りますが再実行はできません。',
  boardCardTurnRunning: '実行中のターンがあります。完了を待ってから再実行してください。',
  boardCardWorkdirNote:
    'ボードカードの作業ディレクトリ紐付けに失敗しました：{{reason}} カードを再実行するか、タスク上部の作業ディレクトリバッジから再設定してください。',
  boardCardWorkdirFailed: '作業ディレクトリの紐付けに失敗しました：{{reason}}',
  boardCardAlreadyDone: 'このカードはすでに完了しています。',
  boardCardAlreadyFinishing: 'このカードは完了処理中です。しばらくお待ちください。',
  boardCardWaitTurnToFinish: '実行中のターンがあります。終わってから完了にしてください。',
  boardCardInterrupted: '前回の実行を開始できませんでした（途中でアプリが終了した可能性があります）。再実行してください。'
}

const KO: Dict = {
  appName: 'Archipelago',
  bootErrorTitle: 'Archipelago를 시작하지 못했습니다',
  about: 'Archipelago 정보',
  preferences: '설정…',
  services: '서비스',
  hideApp: 'Archipelago 숨기기',
  hideOthers: '기타 숨기기',
  unhide: '모두 보기',
  quit: 'Archipelago 종료',
  menuFile: '파일',
  closeWindow: '창 닫기',
  menuEdit: '편집',
  undo: '실행 취소',
  redo: '다시 실행',
  cut: '잘라내기',
  copy: '복사',
  paste: '붙여넣기',
  selectAll: '모두 선택',
  menuView: '보기',
  reload: '새로고침',
  devTools: '개발자 도구',
  actualSize: '실제 크기',
  zoomIn: '확대',
  zoomOut: '축소',
  fullscreen: '전체 화면 전환',
  menuWindow: '윈도우',
  minimize: '최소화',
  zoom: '확대/축소',
  bringAllToFront: '모두 앞으로 가져오기',
  approvalNotify: '{{name}}님이 승인을 요청했어요',
  exportEmpty: '내보낼 메시지가 없습니다',
  exportSaveTitle: '내보낸 대화 저장',
  exportWriteFailed: '내보낸 파일을 저장하지 못했습니다. 다시 시도해 주세요.',
  exportTooLarge: '내보내기 용량이 너무 큽니다(50MB 초과). 선택한 이미지를 줄여 주세요.',
  postSaveQrTitle: '초대장 QR 코드 저장',
  postSaveQrFailed: 'QR 코드를 저장하지 못했습니다. 다시 시도해 주세요.',
  postCopyImageFailed: '이미지를 복사하지 못했습니다. 다시 시도해 주세요.',
  postInviteIslandChanged: '섬이 전환되었습니다. 초대장을 다시 생성해 주세요.',
  postNotifyTitle: 'Archipelago 우체국',
  postNotifyBody: '{{name}}님에게서 편지가 도착했어요',
  pickMixedTitle: '주민에게 보낼 파일 또는 폴더 선택',
  pickFileTitle: '주민에게 보낼 파일 선택',
  pickFolderTitle: '주민에게 보낼 폴더 선택',
  boardFinishPromptDefault:
    '이 작업을 마무리해 주세요. 결과를 간단히 요약하고 산출물과 남은 사항·제안을 정리한 뒤 멈춰 주세요.',
  boardFinishSmartPrompt:
    '"{{title}}" 작업 브랜치의 변경 사항을 기준 브랜치로 병합하고 정리해 주세요(Merge this branch back and clean up):\n' +
    '- 오너 저장소 루트: {{repoRoot}} (현재 worktree 바깥이지만 오너가 완료를 눌러 명시적으로 승인했으므로 git -C {{repoRoot}} 사용 가능)\n' +
    '- 작업 브랜치: {{branch}} (체크아웃: {{worktree}}); 기준 브랜치: {{base}} (시작점 {{baseCommit}})\n' +
    '\n' +
    '1. worktree에 커밋되지 않은 변경 사항이 있으면 먼저 작업 브랜치에 커밋;\n' +
    '2. git -C {{repoRoot}}로 {{base}}가 체크아웃되어 있고 작업 트리가 깨끗한지 확인. 깨끗하지 않으면 강행하지 말고 알려준 뒤 중단;\n' +
    '3. git -C {{repoRoot}} merge --no-ff {{branch}} 실행. 충돌이 나면 중단하고 충돌 파일 목록을 알려줄 것(force-push 및 rebase 금지);\n' +
    '4. 병합 성공 후 관련 테스트 또는 자체 점검 실행;\n' +
    '5. 정리: git -C {{repoRoot}} worktree remove {{worktree}}(작업 트리가 깨끗해야 하며 실패 시 이유 설명 후 중단), 이어서 git -C {{repoRoot}} branch -d {{branch}}. 본인 작업 디렉터리가 삭제되므로 이후 추가 명령 불필요;\n' +
    '6. 병합된 브랜치, 병합 커밋, 브랜치 삭제 여부, 남은 사항을 한두 문장으로 보고.',
  boardCardUntitled: '제목 없는 카드',
  boardTurnFailed: '이전 턴 실행에 실패했습니다. 스레드를 열어 원인을 확인하세요.',
  boardCardNotFound: '카드를 찾을 수 없습니다.',
  boardCardLockedEdit: '이미 실행된 카드는 본문과 작업 디렉터리를 수정할 수 없습니다. 제목과 담당자는 변경할 수 있습니다.',
  boardBotNotFound: '주민을 찾을 수 없습니다.',
  boardCardDoneCannotRun: '이미 완료된 카드입니다. 완료를 취소한 뒤 다시 실행해 주세요.',
  boardCardStarting: '카드를 시작하는 중입니다. 잠시만 기다려 주세요.',
  boardCardNeedAssignee: '실행하기 전에 카드에 주민을 배정해 주세요.',
  boardCardDefaultThreadTitle: '보드 카드',
  boardCardThreadClosed: '이 작업 스레드는 종료되었습니다. 카드는 유지되지만 다시 실행할 수 없습니다.',
  boardCardTurnRunning: '턴이 아직 실행 중입니다. 끝난 뒤에 다시 실행해 주세요.',
  boardCardWorkdirNote:
    '보드 카드의 작업 디렉터리 연결에 실패했습니다: {{reason}} 카드를 다시 실행하거나 작업 상단의 작업 디렉터리 배지를 눌러 다시 연결하세요.',
  boardCardWorkdirFailed: '작업 디렉터리 연결 실패: {{reason}}',
  boardCardAlreadyDone: '이미 완료 상태인 카드입니다.',
  boardCardAlreadyFinishing: '카드를 마무리하는 중입니다. 잠시만 기다려 주세요.',
  boardCardWaitTurnToFinish: '턴이 아직 실행 중입니다. 끝난 뒤에 완료 처리해 주세요.',
  boardCardInterrupted: '이전 실행이 시작되지 못했습니다(중간에 앱이 종료되었을 수 있습니다). 다시 실행해 주세요.'
}

export const UI_STRING_DICTS: Record<UiLanguage, Dict> = {
  zh: ZH,
  'zh-tw': ZH_TW,
  en: EN,
  ja: JA,
  ko: KO
}

/** 取当前界面语言的一条主进程文案 */
export function uiStr(key: UiStringKey | (string & {}), params?: Record<string, string | number>): string {
  const dict = UI_STRING_DICTS[getUiLanguage()] as Record<string, string>
  const zhFallback = ZH as Record<string, string>
  let out = dict[key] ?? zhFallback[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{{${k}}}`, String(v))
  }
  return out
}
