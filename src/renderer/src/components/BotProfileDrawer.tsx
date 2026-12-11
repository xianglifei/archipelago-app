import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AppWindow,
  BellRing,
  ClipboardList,
  BookMarked,
  BookOpen,
  CalendarClock,
  CalendarX2,
  Check,
  CircleHelp,
  CircleMinus,
  ChevronDown,
  ChevronLeft,
  ExternalLink,
  ChevronRight,
  Eraser,
  FilePenLine,
  FilePlus2,
  FileSearch,
  FileText,
  FolderGit2,
  FolderOpen,
  Globe,
  GraduationCap,
  IdCard,
  ListChecks,
  Megaphone,
  NotebookPen,
  Package,
  PackageOpen,
  PenLine,
  Search,
  Send,
  SquareTerminal,
  TextSearch,
  Trash2,
  Contact,
  Inbox,
  Mail,
  UserPlus,
  UserRoundPen,
  UsersRound,
  Wrench,
  X
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Bot, BotCapability, BotFileEntry, BotPermission, BotSkillEntry, BotTask, TaskThreadInfo, ToolId } from '@shared/types'
import { ARCHETYPES } from '@shared/archetypes'
import { api, onSkillsChanged, onTasksChanged } from '../api'
import ResidentAvatar from './ResidentAvatar'
import AvatarEditModal from './AvatarEditModal'
import { formatStamp } from '../utils/time'
import { openFileSmart } from '../utils/open-file'
import { useTranslation } from '../i18n'
import { archetypeDisplayName, archetypeShortBlurb } from '../i18n/localized'

// 居民档案卡(M2.4):档案(信息/模型/人设/权限)+ 技能(实际拥有的工具)+ 文件(经手写过的文件)+ 定时(定时任务) 四个页签(记忆入口统一归 设置 → 记忆)
// 送别入口在侧栏会话行「更多(⋯)」菜单,此处只做档案编辑
// 权限两档(2026-10-27 重构):半自动=危险动作先问;全自动=自动审批,直接执行但留痕可回看
type TFn = (key: string, opts?: Record<string, unknown>) => string

function permissions(t: TFn): { id: BotPermission; label: string; desc: string }[] {
  return [
    { id: 'semi', label: t('profile.semiLabel'), desc: t('profile.semiDesc') },
    { id: 'auto', label: t('profile.autoLabel'), desc: t('profile.autoDesc') }
  ]
}

/** 抽屉窄输入框里的路径缩写:家目录折为 ~,超过两级保留「…/上级/末级」,让重点目录名始终可见 */
function compactPathDisplay(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/'
  const norm = trimmed.replace(/[\\/]+$/, '') || sep
  const homeMatch = norm.match(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?:[\\/](.*))?$/)
  if (homeMatch) {
    const rest = homeMatch[1]
    if (!rest) return '~'
    const parts = rest.split(/[\\/]/).filter(Boolean)
    if (parts.length <= 2) return `~/${parts.join('/')}`
    return `…/${parts.slice(-2).join('/')}`
  }
  const parts = norm.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return norm
  return `…/${parts.slice(-2).join('/')}`
}
export default function BotProfileDrawer({
  bot,
  task,
  onClose,
  onChanged
}: {
  bot: Bot
  task?: TaskThreadInfo
  onClose: () => void
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<'profile' | 'skills' | 'files' | 'tasks'>('profile')
  const [subPage, setSubPage] = useState<'persona' | null>(null)
  const [name, setName] = useState(bot.name)
  const [role, setRole] = useState(bot.role)
  const [archetype, setArchetype] = useState(bot.archetype)
  const [persona, setPersona] = useState(bot.persona)
  const [savedPersona, setSavedPersona] = useState(bot.persona)
  const [permission, setPermission] = useState<BotPermission>(bot.permission)
  const [workspacePath, setWorkspacePath] = useState(bot.workspacePath)
  const [workspaceFocused, setWorkspaceFocused] = useState(false)
  const [archOpen, setArchOpen] = useState(false)
  const archMenuRef = useRef<HTMLDivElement | null>(null)
  const [editingAvatar, setEditingAvatar] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 空名报错单独走行内(名字标题行右侧);与全局 error 分开
  const [nameError, setNameError] = useState<string | null>(null)

  // 即时自动保存:选择类(性格/权限/挑目录)立即落库;文本类(名字/岗位/角色提示词/路径)只在失焦、
  // 显式保存、返回或非组合态回车时落库,绝不在输入中途(如拼音/英文打一半)触发保存与界面刷新
  const flashTimerRef = useRef<number | null>(null)
  const saveSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const savedRef = useRef({
    botId: bot.id,
    name: bot.name,
    role: bot.role,
    archetype: bot.archetype,
    persona: bot.persona,
    permission: bot.permission,
    workspacePath: bot.workspacePath
  })
  const draftRef = useRef({
    botId: bot.id,
    name,
    role,
    archetype,
    persona,
    permission,
    workspacePath
  })
  draftRef.current = { botId: bot.id, name, role, archetype, persona, permission, workspacePath }

  const showSavedFlash = useCallback((): void => {
    if (!mountedRef.current) return
    setSavedFlash(true)
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setSavedFlash(false)
    }, 1200)
  }, [])

  const commitPatch = useCallback(
    async (
      targetBotId: string,
      patch: {
        name?: string
        role?: string
        archetype?: string
        persona?: string
        permission?: BotPermission
        workspacePath?: string
      }
    ): Promise<void> => {
      if (Object.keys(patch).length === 0) return
      const seq = ++saveSeqRef.current
      if (mountedRef.current && draftRef.current.botId === targetBotId) setError(null)
      try {
        await api.botsUpdate(targetBotId, patch)
        if (savedRef.current.botId === targetBotId) {
          savedRef.current = { ...savedRef.current, ...patch }
          if (patch.persona !== undefined && mountedRef.current) {
            setSavedPersona(patch.persona)
          }
        }
        onChanged()
        if (seq === saveSeqRef.current && draftRef.current.botId === targetBotId) {
          showSavedFlash()
        }
      } catch (err) {
        if (!mountedRef.current || draftRef.current.botId !== targetBotId) return
        const msg = err instanceof Error ? err.message : String(err)
        // locale:protocol —— 匹配主进程中文错误前缀(居民世界文本保持中文,见双语方案 C 域)
        if (msg.includes('名字是必填')) setNameError(t('profile.nameRequired'))
        else setError(msg)
      }
    },
    [onChanged, showSavedFlash, t]
  )

  const flushTextDraft = useCallback(
    (restoreEmptyName = false): void => {
      const d = draftRef.current
      const s = savedRef.current
      if (d.botId !== s.botId) return
      const patch: { name?: string; role?: string; persona?: string; workspacePath?: string } = {}
      if (d.name !== s.name) {
        if (!d.name.trim()) {
          if (restoreEmptyName && mountedRef.current) {
            setName(s.name)
            setNameError(null)
          } else if (mountedRef.current) {
            setNameError(t('profile.nameRequired'))
          }
        } else {
          patch.name = d.name
        }
      }
      if (d.role !== s.role) patch.role = d.role
      if (d.persona.trim() !== s.persona.trim()) patch.persona = d.persona.trim()
      if (d.workspacePath !== s.workspacePath) patch.workspacePath = d.workspacePath
      if (Object.keys(patch).length > 0) void commitPatch(d.botId, patch)
    },
    [commitPatch, t]
  )

  // 卸载时冲刷:经 ref 取最新的 flushTextDraft。不能把它直接放进依赖数组——它随 onChanged / t 的引用
  // 变化而变化(MainScreen 传入的 onChanged 是内联箭头函数),父组件每次重渲染(消息流式输出时每秒多次)
  // 都会触发一遍 cleanup,等于在输入中途把半截名字存进库,与上面「绝不在输入中途触发保存」的约定相悖
  const flushDraftRef = useRef(flushTextDraft)
  flushDraftRef.current = flushTextDraft

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      flushDraftRef.current(false)
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    }
  }, [])

  // 0.9.2 自走查(D3):切换居民时面板与页签保持稳定,仅刷新内容——
  // 切走前冲刷上一位居民已修改但尚未失焦的文本,避免丢失或串写
  useEffect(() => {
    if (savedRef.current.botId !== bot.id) flushTextDraft(false)
    savedRef.current = {
      botId: bot.id,
      name: bot.name,
      role: bot.role,
      archetype: bot.archetype,
      persona: bot.persona,
      permission: bot.permission,
      workspacePath: bot.workspacePath
    }
    setName(bot.name)
    setRole(bot.role)
    setArchetype(bot.archetype)
    setPersona(bot.persona)
    setSavedPersona(bot.persona)
    setPermission(bot.permission)
    setWorkspacePath(bot.workspacePath)
    setArchOpen(false)
    setSubPage(null)
    setEditingAvatar(false)
    setSavedFlash(false)
    setError(null)
    setNameError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id])

  // 外部更新同步(如居民在对话中调用 update_resident 修改自己的人设):仅在当前无本地未保存草稿时刷新
  useEffect(() => {
    if (savedRef.current.botId !== bot.id) return
    if (draftRef.current.persona.trim() === savedRef.current.persona.trim() && bot.persona !== savedRef.current.persona) {
      savedRef.current.persona = bot.persona
      setPersona(bot.persona)
      setSavedPersona(bot.persona)
    }
  }, [bot.id, bot.persona])

  useEffect(() => {
    if (!archOpen) return
    const onDown = (e: MouseEvent): void => {
      if (archMenuRef.current && !archMenuRef.current.contains(e.target as Node)) {
        setArchOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setArchOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [archOpen])

  async function pickWorkspace(): Promise<void> {
    const dir = await api.pickDirectory()
    if (dir) {
      setWorkspacePath(dir)
      if (dir !== savedRef.current.workspacePath) void commitPatch(bot.id, { workspacePath: dir })
    }
  }

  async function pickTaskWorkdir(): Promise<void> {
    if (!task) return
    const dir = await api.pickDirectory()
    if (!dir) return
    setError(null)
    try {
      const r = await api.taskThreadSetWorkdir(task.id, dir)
      if (!r.ok && mountedRef.current) setError(r.message)
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    }
  }

  const personaDirty = persona.trim() !== savedPersona.trim()

  if (subPage === 'persona') {
    return (
      <aside className="drawer drawer-subpage">
        <div className="drawer-sub-head">
          <button
            type="button"
            className="drawer-back-btn"
            onClick={() => {
              flushTextDraft(false)
              setSubPage(null)
            }}
          >
            <ChevronLeft size={16} />
            <span>{t('common.back')}</span>
          </button>
          <div className="drawer-sub-head-right">
            {savedFlash && <span className="drawer-saved-pill">{t('common.saved')}</span>}
            <button className="icon-btn ghost-btn sm" onClick={onClose} title={t('common.close')}>
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="drawer-sub-title-row qmark-host">
          <span className="drawer-sub-title">
            {t('profile.persona')}
            <span
              className="qmark qmark-down"
              data-tip={t('profile.personaHint')}
              tabIndex={0}
              aria-label={t('profile.personaHint')}
            >
              <CircleHelp size={13} />
            </span>
          </span>
          <span className="drawer-sub-bot">{bot.name}</span>
        </div>

        <textarea
          className="input drawer-persona-editor"
          value={persona}
          onChange={(e) => setPersona(e.target.value)}
          onBlur={() => flushTextDraft(false)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              flushTextDraft(false)
            }
          }}
          placeholder={t('profile.personaPlaceholder')}
          autoFocus
        />

        {error && <div className="wizard-error">{error}</div>}

        <div className="drawer-sub-foot">
          <span className="drawer-sub-count">{t('profile.personaChars', { count: persona.trim().length })}</span>
          <button
            type="button"
            className="btn primary sm"
            disabled={!personaDirty}
            onClick={() => flushTextDraft(false)}
          >
            {t('common.save')}
          </button>
        </div>
      </aside>
    )
  }

  return (
    <aside className="drawer">
        {/* 2026-10-23 评审:顶部行与大头像二合一,大头像即编辑入口。
          0.9.2 自走查(D1,修订上述决策):头像右侧信息列加回名字——名字 → 标签 → 入住时间;
          标签样式与岛务长统一(C3),不再用弱化版 */}
      <div className="drawer-head">
        <button
          type="button"
          className="drawer-avatar-btn"
          onClick={() => setEditingAvatar(true)}
        >
          <ResidentAvatar
            appearance={bot.appearance}
            fallbackName={bot.name}
            fallbackColor={bot.color}
            size="xl"
          />
          <span className="avatar-edit-hint" aria-hidden>
            <PenLine size={18} />
          </span>
        </button>
        <div className="drawer-head-info">
          {/* 截图评审(v6 修订):两行——第一行名字+标签同行,第二行入住时间(原三行太松散) */}
          <div className="drawer-name-row">
            <span className="drawer-name">{bot.name}</span>
            {bot.isMain ? (
              <span className="badge">{t('common.steward')}</span>
            ) : bot.role ? (
              <span className="badge">{bot.role}</span>
            ) : null}
          </div>
          <div className="chat-sub">{t('profile.movedIn', { date: bot.createdAt.slice(0, 10) })}</div>
        </div>
        {savedFlash && <span className="drawer-saved-pill">{t('common.saved')}</span>}
        <button className="icon-btn ghost-btn sm" onClick={onClose} title={t('common.close')}>
          <X size={14} />
        </button>
      </div>

      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'profile'}
          className={`tab ${tab === 'profile' ? 'active' : ''}`}
          onClick={() => setTab('profile')}
        >
          {t('profile.tabProfile')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'skills'}
          className={`tab ${tab === 'skills' ? 'active' : ''}`}
          onClick={() => setTab('skills')}
        >
          {t('profile.tabSkills')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'files'}
          className={`tab ${tab === 'files' ? 'active' : ''}`}
          onClick={() => setTab('files')}
        >
          {t('profile.tabFiles')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'tasks'}
          className={`tab ${tab === 'tasks' ? 'active' : ''}`}
          onClick={() => setTab('tasks')}
        >
          {t('profile.tabTasks')}
        </button>
      </div>

      {tab === 'skills' ? (
        <SkillsTab bot={bot} />
      ) : tab === 'files' ? (
        <FilesTab bot={bot} />
      ) : tab === 'tasks' ? (
        <TasksTab bot={bot} />
      ) : (
        <>
          <div className="drawer-inline-field">
            <label className="field-label drawer-inline-label">{t('profile.name')}</label>
            <input
              className="input"
              value={name}
              onChange={(e) => {
                const v = e.target.value
                setName(v)
                if (nameError && v.trim()) setNameError(null)
              }}
              onBlur={() => flushTextDraft(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.currentTarget.blur()
                }
              }}
            />
          </div>
          {nameError && <div className="drawer-inline-error">{nameError}</div>}

          <div className="drawer-inline-field">
            <label className="field-label drawer-inline-label">{t('profile.role')}</label>
            <input
              className="input"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              onBlur={() => flushTextDraft(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
              }}
              placeholder={t('profile.rolePlaceholder')}
            />
          </div>

          <div className="drawer-inline-field">
            <label className="field-label drawer-inline-label">{t('profile.archetype')}</label>
            <div className="drawer-arch-picker" ref={archMenuRef}>
              <button
                type="button"
                className={`input drawer-arch-trigger ${archOpen ? 'open' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={archOpen}
                onClick={() => setArchOpen((v) => !v)}
              >
                <span className="drawer-arch-trigger-text">
                  {(() => {
                    const cur = ARCHETYPES.find((a) => a.id === archetype)
                    return cur ? archetypeDisplayName(t, cur) : archetype
                  })()}
                </span>
                <ChevronDown size={14} className="drawer-arch-chevron" />
              </button>
              {archOpen && (
                <div className="drawer-arch-menu" role="listbox" aria-label={t('profile.archetype')}>
                  {/* 8 型全员可选(2026-10-26 审阅会):合上只显示性格短名,展开下拉附 ≤12 字极简说明 */}
                  {ARCHETYPES.map((a) => {
                    const active = a.id === archetype
                    return (
                      <button
                        key={a.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`drawer-arch-option ${active ? 'active' : ''}`}
                        onClick={() => {
                          setArchOpen(false)
                          if (a.id === archetype) return
                          setArchetype(a.id)
                          void commitPatch(bot.id, { archetype: a.id })
                        }}
                      >
                        <span className="drawer-arch-option-label">
                          {t('profile.archetypeOption', {
                            name: archetypeDisplayName(t, a),
                            blurb: archetypeShortBlurb(t, a)
                          })}
                        </span>
                        {active && <Check size={14} className="drawer-arch-check" />}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="drawer-inline-field drawer-persona-field">
            <label className="field-label drawer-inline-label">{t('profile.persona')}</label>
            <button
              type="button"
              className="input drawer-sub-entry-btn"
              onClick={() => {
                flushTextDraft(false)
                setSubPage('persona')
              }}
            >
              <span className={`drawer-sub-entry-text ${persona.trim() ? '' : 'empty'}`}>
                {persona.trim() || t('profile.personaEmpty')}
              </span>
              <ChevronRight size={14} className="drawer-sub-entry-chevron" />
            </button>
          </div>

          {error && <div className="wizard-error">{error}</div>}

          <label className="field-label">
            {t('profile.permission')}
            <span
              className="qmark"
              data-tip={t('profile.permissionTip')}
              tabIndex={0}
              aria-label={t('profile.permissionTip')}
            >
              <CircleHelp size={13} />
            </span>
          </label>
          <div className="perm-options" role="radiogroup" aria-label={t('profile.permission')}>
            {permissions(t).map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={permission === p.id}
                className={`perm-option ${permission === p.id ? 'active' : ''}`}
                onClick={() => {
                  if (permission === p.id) return
                  setPermission(p.id)
                  void commitPatch(bot.id, { permission: p.id })
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* 工作区说明收进问号浮窗(2026-12-01 走查,仿设置页 .qmark 标准件):表单中部宿主默认朝上开 */}
          <label className="field-label">
            {t('profile.workspace')}
            <span
              className="qmark"
              data-tip={t('profile.workspaceHint')}
              tabIndex={0}
              aria-label={t('profile.workspaceHint')}
            >
              <CircleHelp size={13} />
            </span>
          </label>
          <div className="workspace-row">
            <input
              className="input"
              value={workspaceFocused ? workspacePath : compactPathDisplay(workspacePath)}
              title={workspacePath}
              onFocus={() => setWorkspaceFocused(true)}
              onChange={(e) => setWorkspacePath(e.target.value)}
              onBlur={() => {
                setWorkspaceFocused(false)
                flushTextDraft(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
              }}
            />
            <button
              type="button"
              className="icon-btn sm workspace-icon-btn"
              onClick={() => void pickWorkspace()}
              title={t('profile.change')}
              aria-label={t('profile.change')}
            >
              <FolderOpen size={14} />
            </button>
            <button
              type="button"
              className="icon-btn sm workspace-icon-btn"
              onClick={() => void api.workspaceOpen(bot.id)}
              title={t('profile.openWorkspaceTip')}
              aria-label={t('profile.openWorkspaceTip')}
            >
              <ExternalLink size={14} />
            </button>
          </div>

          {task && (
            <>
              <label className="field-label">
                {t('profile.taskWorkspace')}
                <span
                  className="qmark"
                  data-tip={t('profile.taskWorkspaceHint')}
                  tabIndex={0}
                  aria-label={t('profile.taskWorkspaceHint')}
                >
                  <CircleHelp size={13} />
                </span>
              </label>
              <div className="workspace-row">
                <input
                  className="input"
                  readOnly
                  value={task.workdirPath ? compactPathDisplay(task.workdirPath) : ''}
                  title={task.wtError ?? task.workdirPath ?? ''}
                  placeholder={t('profile.taskWorkspacePlaceholder')}
                />
                <button
                  type="button"
                  className="icon-btn sm workspace-icon-btn"
                  onClick={() => void pickTaskWorkdir()}
                  title={t('profile.change')}
                  aria-label={t('profile.change')}
                >
                  <FolderOpen size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn sm workspace-icon-btn"
                  disabled={!task.workdirPath}
                  onClick={() => {
                    if (task.workdirPath) void api.openPath(task.workdirPath)
                  }}
                  title={t('profile.openTaskWorkspaceTip')}
                  aria-label={t('profile.openTaskWorkspaceTip')}
                >
                  <ExternalLink size={14} />
                </button>
              </div>
            </>
          )}
        </>
      )}

      {editingAvatar && (
        <AvatarEditModal
          bot={bot}
          onClose={() => setEditingAvatar(false)}
          onSaved={() => {
            setEditingAvatar(false)
            onChanged()
          }}
        />
      )}
    </aside>
  )
}

// 技能图标映射:Record<ToolId> 全集强制——新增内置工具(先在 shared/types.ts 的 ToolId 登记)
// 之后此处漏配图标,typecheck:web 直接红;Wrench 为运行期兜底,任何情况下不出空图标
const SKILL_ICONS: Record<ToolId, LucideIcon> = {
  invite_resident: UserPlus,
  update_resident: UserRoundPen,
  send_message: Send,
  create_group: UsersRound,
  dissolve_group: Trash2,
  post_to_group: Megaphone,
  create_skill: NotebookPen,
  update_skill: FilePenLine,
  install_skill: GraduationCap,
  uninstall_skill: Eraser,
  load_skill: BookMarked,
  import_skill: PackageOpen,
  set_task: BellRing,
  open_task: ClipboardList,
  rename_task: PenLine,
  set_task_workdir: FolderGit2,
  update_task: CalendarClock,
  cancel_task: CalendarX2,
  list_tasks: ListChecks,
  read_own_chat: Search,
  read_my_profile: IdCard,
  web_search: Globe,
  web_fetch: BookOpen,
  read_file: FileText,
  list_dir: FolderOpen,
  find_files: FileSearch,
  search_files: TextSearch,
  write_file: FilePlus2,
  edit_file: FilePenLine,
  present_artifact: AppWindow,
  run_command: SquareTerminal,
  send_letter: Mail,
  read_mailbox: Inbox,
  list_contacts: Contact
}

// 技能页签(M7 第一块,2026-10-29;2026-10-30 评审改版):居民基础工具包永远第一组(人人标配,默认折叠),
// 学会的技能卡列在其下(工具是手,技能是手艺);不显示版本号/更新时间,卸下一键即卸不二次确认
// (卸下只是从 TA 面板移除,技能卡留在技能中心,随时可再装回)
function SkillsTab({ bot }: { bot: Bot }) {
  const { t } = useTranslation()
  const [caps, setCaps] = useState<BotCapability[] | null>(null)
  const [skills, setSkills] = useState<BotSkillEntry[] | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [disabledOpen, setDisabledOpen] = useState(false)
  const [skillError, setSkillError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)

  useEffect(() => {
    // 切居民时丢弃在途旧结果(2026-11-06 codex 审查修复:迟到的 A 数据会覆盖 B 的页签)
    let alive = true
    api
      .botCapabilities(bot.id)
      .then((rows) => {
        if (alive) setCaps(rows)
      })
      .catch(() => {
        if (alive) setCaps([])
      })
    return () => {
      alive = false
    }
  }, [bot.id])

  useEffect(() => {
    let alive = true
    const load = (): void => {
      api
        .botSkills(bot.id)
        .then((rows) => {
          if (alive) setSkills(rows)
        })
        .catch(() => {
          if (alive) setSkills([])
        })
    }
    load()
    const off = onSkillsChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [bot.id])

  async function uninstall(skill: BotSkillEntry): Promise<void> {
    if (removing !== null) return
    setRemoving(skill.id)
    setSkillError(null)
    try {
      await api.skillsUninstall(skill.id, bot.id)
      setSkills((items) => items?.filter((item) => item.id !== skill.id) ?? null)
    } catch {
      setSkillError(t('profile.uninstallFailed', { name: skill.name }))
    } finally {
      setRemoving(null)
    }
  }

  return (
    <div className="skills-panel">
      {/* 页题+说明浮窗(2026-12-01 走查):导语降为标题行,工具vs技能的关系收进问号浮窗;
          内容顶行宿主朝下开(qmark-down),朝上会被抽屉滚动容器上缘裁掉——同 MemoryPanel 先例 */}
      <label className="field-label card-section-title qmark-host">
        {t('profile.skillsLead')}
        <span
          className="qmark qmark-down"
          data-tip={t('profile.skillsTip')}
          tabIndex={0}
          aria-label={t('profile.skillsTip')}
        >
          <CircleHelp size={13} />
        </span>
      </label>
      <div className="skill-pack">
        <button
          className="skill-pack-head"
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? t('profile.packCollapse') : t('profile.packExpand')}
        >
          <span className="skill-icon pack">
            <Package size={16} />
          </span>
          <span className="skill-pack-text">
            <span className="skill-pack-name">{t('profile.packName')}</span>
            <span className="skill-pack-desc">
              {caps ? t('profile.packCount', { count: caps.length }) : t('common.loading')}
            </span>
          </span>
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        {expanded && (
          <div className="skill-list">
            {caps?.map((c) => {
              const Icon = SKILL_ICONS[c.id] ?? Wrench
              return (
                <div className="skill-item" key={c.id}>
                  <span className="skill-icon">
                    <Icon size={15} />
                  </span>
                  <div className="skill-body">
                    <span className="skill-name">{c.name}</span>
                    <span className="skill-desc">{c.desc}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
      {skills && skills.length > 0 && (
        <div className="skills-own">
          <div className="skill-list">
            {skills.filter((s) => !s.frozen).map((s) => (
              <div className={`skill-item own ${s.frozen ? 'frozen' : ''}`} key={s.id}>
                <div className="skill-body">
                  <span className="skill-name">
                    {s.name}
                    {!s.isCreator && <span className="file-badge">
                      {s.origin === 'imported'
                        ? t('skills.importedByYou')
                        : s.origin === 'official'
                          ? t('skills.fromOfficial')
                          : t('profile.fromCreator', { name: s.creatorName ?? t('profile.goneResident') })}
                    </span>}
                    {s.frozen ? <span className="file-badge warn">{t('profile.frozen')}</span> : null}
                  </span>
                  <span className="skill-desc">{s.description}</span>
                </div>
                <div className="skill-actions">
                  <button
                    type="button"
                    className="icon-btn sm ghost-btn skill-remove"
                    title={t('profile.uninstallTip')}
                    disabled={removing !== null}
                    aria-label={t('profile.uninstallNamed', { name: s.name })}
                    onClick={() => void uninstall(s)}
                  >
                    <CircleMinus size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {!!skills?.some((s) => s.frozen) && <div className="skills-disabled">
        <button type="button" className="task-archive-head" aria-expanded={disabledOpen} onClick={() => setDisabledOpen((v) => !v)}>
          {disabledOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {t('profile.disabledSkills', { count: skills.filter((s) => s.frozen).length })}
        </button>
        {disabledOpen && <div className="skill-list">{skills.filter((s) => s.frozen).map((skill) => <div className="skill-item own frozen" key={skill.id}>
          <div className="skill-body"><span className="skill-name">{skill.name}{!skill.isCreator && <span className="file-badge">{skill.origin === 'imported' ? t('skills.importedByYou') : skill.origin === 'official' ? t('skills.fromOfficial') : t('profile.fromCreator', { name: skill.creatorName ?? t('profile.goneResident') })}</span>}</span><span className="skill-desc">{skill.description}</span></div>
          <button className="icon-btn sm ghost-btn skill-remove" disabled={removing !== null} title={t('profile.uninstallTip')} aria-label={t('profile.uninstallNamed', { name: skill.name })} onClick={() => void uninstall(skill)}><CircleMinus size={15} /></button>
        </div>)}</div>}
      </div>}
      {skillError && <p className="profile-action-error" role="alert">{skillError}</p>}
    </div>
  )
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

// 文件页签:该居民经手写过的文件(write_file 新建 / edit_file 修改),数据来自审计记录而非实时扫盘
// 是 §1「永远可见」在文件维度的回看索引;点行=用系统默认程序直接打开,右上角按钮=在 Finder 里打开所在文件夹
// 已删除的置灰保留以示曾经写过,不可点
function FilesTab({ bot }: { bot: Bot }) {
  const { t } = useTranslation()
  const [files, setFiles] = useState<BotFileEntry[] | null>(null)

  useEffect(() => {
    // 切居民先进加载态并丢弃在途旧结果(2026-11-06 codex 审查修复:迟到的 A 文件列表
    // 会显示在 B 的档案里)
    let alive = true
    setFiles(null)
    api
      .botFiles(bot.id)
      .then((rows) => {
        if (alive) setFiles(rows)
      })
      .catch(() => {
        if (alive) setFiles([])
      })
    return () => {
      alive = false
    }
  }, [bot.id])

  if (!files) return <p className="modal-lead">{t('common.loading')}</p>
  if (files.length === 0) {
    return (
      <div className="files-panel">
        <p className="modal-lead">{t('profile.filesEmpty')}</p>
        <p className="perm-desc">{t('profile.filesEmptyHint')}</p>
      </div>
    )
  }

  return (
    <div className="files-panel">
      {/* 页题+说明浮窗(2026-12-01 走查):交互说明(点行打开/右上角开文件夹)收进问号浮窗,
          同技能页 qmark-down;空态引导(filesEmptyHint)保持可见不收 */}
      <label className="field-label card-section-title qmark-host">
        {t('profile.filesTitle')}
        <span
          className="qmark qmark-down"
          data-tip={t('profile.filesLead')}
          tabIndex={0}
          aria-label={t('profile.filesLead')}
        >
          <CircleHelp size={13} />
        </span>
      </label>
      <div className="file-list">
        {files.map((f) => (
          <div
            key={f.path}
            className={`file-item ${f.exists ? '' : 'missing'}`}
            title={
              f.exists
                ? f.path
                : f.statError
                  ? t('profile.fileNoAccess', { path: f.path, error: f.statError })
                  : t('profile.fileGoneTip', { path: f.path })
            }
            onClick={() => {
              // .md 进内置阅读器(2026-11-06),其余系统默认应用
              if (f.exists) void openFileSmart(f.path)
            }}
          >
            <span className="skill-icon">{f.created ? <FilePlus2 size={15} /> : <FilePenLine size={15} />}</span>
            <div className="file-body">
              <span className="file-name">
                {/* 文件名单独包一层:匿名 flex 子项的 min-width 会让无空格的长文件名永不换行(溢出卡片),
                    中文名却按字换行——同行里换行长短短不一;包成显式 span + min-width:0 统一为「用满行宽才换」 */}
                <span className="file-name-text">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                {f.created ? <span className="file-badge">{t('profile.fileNew')}</span> : null}
                {!f.inWorkspace ? <span className="file-badge warn">{t('profile.fileOutside')}</span> : null}
                {!f.exists
                  ? f.statError
                    ? <span className="file-badge warn" title={t('profile.fileNoAccessBadgeTip', { error: f.statError })}>{t('profile.fileNoAccessShort')}</span>
                    : <span className="file-badge gone">{t('profile.fileGone')}</span>
                  : null}
              </span>
              <span className="file-path">{f.displayPath}</span>
              <span className="file-meta">
                {t('profile.fileOps', { time: formatStamp(f.lastAt), count: f.ops })}
                {f.size !== null ? ` · ${formatBytes(f.size)}` : ''}
              </span>
            </div>
            {f.exists && (
              <div className="file-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  className="icon-btn sm ghost-btn"
                  title={t('profile.revealFolder')}
                  onClick={() => void api.revealInFolder(f.path)}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

// 任务页签(2026-10-29 定时任务;2026-10-30 评审改版):TA 的任务清单——进行中在前、留档在后,是「岛主看
// 居民记住了哪些任务」的信任视图。创建入口是对话本身,这里只读 + 取消;取消一键即取消不二次确认
// (创建成本是一句话),不显示提醒/做事标签与岛主原话行;历史默认折叠,只留「任务历史」入口
function TasksTab({ bot }: { bot: Bot }) {
  const { t } = useTranslation()
  const [tasks, setTasks] = useState<BotTask[] | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [taskError, setTaskError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      api
        .botTasks(bot.id)
        .then((rows) => {
          if (alive) setTasks(rows)
        })
        .catch(() => {
          if (alive) setTasks([])
        })
    }
    load()
    const off = onTasksChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [bot.id])

  async function cancel(task: BotTask): Promise<void> {
    if (cancelling) return
    setCancelling(task.id)
    setTaskError(null)
    try {
      await api.tasksCancel(task.id, bot.id)
      setTasks(await api.botTasks(bot.id))
    } catch {
      setTaskError(t('profile.cancelFailed'))
    } finally {
      setCancelling(null)
    }
  }

  if (!tasks) return <p className="modal-lead">{t('common.loading')}</p>

  const active = tasks.filter((x) => x.status === 'pending' || x.status === 'active' || x.status === 'paused')
  const archive = tasks.filter((x) => x.status !== 'pending' && x.status !== 'active' && x.status !== 'paused')

  return (
    <div className="tasks-panel">
      {/* 页题+说明浮窗(2026-12-01 走查):「查看定时任务。」废话导语删除,创建入口/不开机不跑
          收进问号浮窗;空态在「暂无定时任务」下补引导(原孤儿词条 tasksEmptyHint 转正,
          与文件空态 filesEmpty+filesEmptyHint 同款) */}
      <label className="field-label card-section-title qmark-host">
        {t('profile.tasksTitle')}
        <span
          className="qmark qmark-down"
          data-tip={t('profile.tasksTip')}
          tabIndex={0}
          aria-label={t('profile.tasksTip')}
        >
          <CircleHelp size={13} />
        </span>
      </label>
      {tasks.length === 0 && (
        <div className="drawer-empty-card">
          <span className="drawer-empty-icon" aria-hidden>
            <CalendarClock size={18} />
          </span>
          <span className="drawer-empty-text">{t('profile.tasksEmpty')}</span>
        </div>
      )}
      {taskError && <p className="profile-action-error" role="alert">{taskError}</p>}
      {active.length > 0 && (
        <div className="task-list">
          {active.map((task) => (
            <div className="task-item" key={task.id}>
              <CalendarClock size={16} className="task-card-icon" />
              <div className="task-body">
                <span className="task-title">{task.title}</span>
                <span className="task-schedule">{task.scheduleText}</span>
              </div>
              <div className="task-actions">
                <button
                  type="button"
                  className="icon-btn sm ghost-btn skill-remove"
                  title={t('profile.cancelTaskTip')}
                  disabled={cancelling !== null}
                  onClick={() => void cancel(task)}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {archive.length > 0 && (
        <div className="task-archive">
          <button
            type="button"
            className="task-archive-head"
            onClick={() => setArchiveOpen((v) => !v)}
          >
            {archiveOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {t('profile.tasksArchive', { count: archive.length })}
          </button>
          {archiveOpen && (
            <div className="task-list">
              {archive.map((task) => (
                <div className="task-item archived" key={task.id}>
                  <CalendarClock size={15} className="task-card-icon" />
                  <div className="task-body">
                    <span className="task-title">{task.title}</span>
                    <span className="task-schedule">{task.scheduleText}</span>
                    <span className={`task-outcome ${task.status === 'failed' ? 'failed' : ''}`}>
                      {task.status === 'missed' ? t('profile.taskMissed') : task.status === 'failed' ? t(task.failReason === 'credits' ? 'profile.taskNotRun' : 'profile.taskFailed') : task.statusText}
                      {task.status === 'failed' && <> · {task.failReason === 'credits' ? t('profile.taskReasonCredits') : task.failReason === 'context' ? t('profile.taskReasonContext') : task.failReason === 'aborted' ? t('profile.taskReasonAborted') : task.failReason === 'error' ? t('profile.taskReasonError') : t('profile.taskReasonUnknown')}</>}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
