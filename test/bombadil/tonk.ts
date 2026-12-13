// Executed by Bombadil inside its own runtime. Keep DOM reads in extract().
import { always } from '@antithesishq/bombadil';
import { extract, actions, weighted } from '@antithesishq/bombadil/browser';
import { defaultActions } from '@antithesishq/bombadil/browser/defaults';
export * from '@antithesishq/bombadil/browser/defaults/properties';

// Exercise both sides of each responsive breakpoint during a conversation.
const resize = actions(() => [
  [320,568], [360,844], [390,844], [667,320], [700,844], [701,900],
  [740,364], [1024,900], [1120,900], [1121,900], [1440,900]
].map(([width,height]) => ({ SetViewport: { width, height } })));
export const explore = weighted([[24, defaultActions], [1, resize]]);

const ui = extract(({ document: d }) => {
  const one = (selector: string) => d.querySelector(selector);
  const all = (selector: string) => Array.from(d.querySelectorAll(selector));
  if (!one('#connection-dot.connected')) return null;
  const shown = (selector: string) => !!one(selector + ':not(.hidden)');
  const expanded = (selector: string) => one(selector)?.getAttribute('aria-expanded') === 'true';
  const view = one('.view:not(.hidden)')?.id;
  const nav = one('[data-view].selected');
  const count = (id: string) => Number(one(id)?.textContent);
  const filters = all('[data-filter]');
  const filter = one('[data-filter].active')?.getAttribute('data-filter');
  const cards = all('#all-tasks .task-card');
  const ids = all('[id]').map(el => el.id);
  const conversations = all('[data-conversation]');
  const active = all('[data-conversation].active');
  const projectName = active[0]?.querySelector('.conversation-project')?.textContent;
  const surfaceTasks = all('.a2ui').map(box=>box.getAttribute('data-task'));
  return {
    projectSelection: one('#project-label')?.textContent === (projectName || 'Projects'),
    projectPanel: !one('#projects-dialog[open]') ||
      ['#project-picker','#project-home','#project-editor'].filter(shown).length===1,
    projectRecents: !shown('#project-recent') || (!!projectName && !!one('.is-empty .welcome') &&
      all('#project-recent .project-row').length<=3),
    tabState: all('.ui-Tabs').every(el=>el.firstElementChild?.querySelectorAll('[aria-pressed="true"]').length===1),
    uniqueSurfaces: new Set(surfaceTasks).size===surfaceTasks.length,
    destination: !one('#settings-dialog[open]') ||
      (one('#provider-input') as HTMLSelectElement).value!=='compatible' || shown('#base-url-label'),
    conversationLinks: all('.message-body a').every(el=>/^https?:/.test(el.getAttribute('href')||'') &&
      !!el.getAttribute('rel')?.includes('noopener')),
    safeSurfaces: all('.a2ui').every(el => !!el.closest('.message.assistant') &&
      !el.querySelector('a,script,iframe,form,input[type=password],img') && !!el.getAttribute('data-task')),
    tools: expanded('#more-tools') === !!one('#chat-tools:popover-open'),
    singleView: all('.view:not(.hidden)').length === 1,
    nav: all('[data-view].selected').length === 1 && nav?.getAttribute('data-view') + '-view' === view,
    current: nav?.getAttribute('aria-current') === 'page' && all('[data-view][aria-current="page"]').length === 1,
    title: one('#page-label')?.textContent === ({'chat-view':'Chat','tasks-view':'Work','memory-view':'Memory','history-view':'History'})[view],
    uniqueIds: new Set(ids).size === ids.length,
    conversations: conversations.length > 0 && active.length === 1 && active[0].getAttribute('aria-current') === 'page',
    filters: filters.length === 4 && all('[data-filter].active').length === 1 &&
      filters.every(el => el.classList.contains('active') === (el.getAttribute('aria-pressed') === 'true')),
    completed: filter !== 'completed' || cards.every(el => !!el.querySelector('.task-status.completed')),
    activeWork: filter !== 'active' || cards.every(el => !el.querySelector('.completed,.failed,.cancelled,.interrupted,.question-form')),
    terminal: cards.every(el => !el.querySelector('.completed,.cancelled,.failed') || !el.querySelector('.question-form,.browser-controls')),
    answers: all('.question-form').every(el => !!el.closest('.task-card')?.querySelector('.task-status.waiting') &&
      !!el.querySelector('input[required][data-reply-task]') && !!el.querySelector('button[type=submit]')),
    attention: shown('#needs-you-button') === (view !== 'tasks-view' && count('#needs-you-count') > 0),
    tasks: shown('#task-count') === (count('#task-count') > 0),
    memory: shown('#memory-count') === (count('#memory-count') > 0) && all('#memory-list .memory-card').length <= count('#memory-count'),
    drawers: !(expanded('#mobile-menu') && expanded('#toggle-activity')),
    sidebar: expanded('#mobile-menu') === one('#main-content').hasAttribute('inert'),
    activity: expanded('#toggle-activity') === !one('#activity-panel').hasAttribute('inert'),
    composer: !!one('#chat-form textarea[aria-label]') && !!one('#chat-form button[type=submit][aria-label]'),
    theme: (d.documentElement.dataset.theme === 'dark') === (one('#theme-toggle')?.getAttribute('aria-pressed') === 'true'),
    singleAction: shown('#send-button') !== shown('#connect-model') && (!shown('#model-label') || shown('#send-button')),
    secret: !!one('#api-key-input[type=password]') && (one('#api-key-input') as HTMLInputElement).value !== 'tonk-test-secret-do-not-display' && !d.body.innerText.includes('tonk-test-secret-do-not-display'),
    backend: !!one('#settings-form input[readonly][value^="Unkernel"]'),
    dialogs: all('dialog[open]').every(el => !!d.getElementById(el.getAttribute('aria-labelledby')) &&
      !!el.querySelector('button[data-close="' + el.id + '"]')),
    overflow: d.documentElement.scrollWidth <= d.documentElement.clientWidth + 1,
    offline: !shown('#offline-banner'),
    schedule: !shown('#reply-context') || !shown('#schedule-field'),
    visibleTime: !(one('#schedule-input') as HTMLInputElement).value || shown('#schedule-field'),
    connections: expanded('#mcp-toggle') === shown('#mcp-panel') && (!shown('#mcp-panel') || expanded('#more-tools')),
    labels: all('button.icon-button').every(el => !!el.getAttribute('aria-label') || !!el.textContent.trim())
  };
});

export const oneView = always(() => !ui.current || ui.current.singleView);
export const selectedNavigation = always(() => !ui.current || ui.current.nav);
export const accessibleNavigation = always(() => !ui.current || ui.current.current);
export const breadcrumb = always(() => !ui.current || ui.current.title);
export const uniqueIds = always(() => !ui.current || ui.current.uniqueIds);
export const currentConversation = always(() => !ui.current || ui.current.conversations);
export const workFilters = always(() => !ui.current || ui.current.filters);
export const completedOnly = always(() => !ui.current || ui.current.completed);
export const inProgressOnly = always(() => !ui.current || ui.current.activeWork);
export const terminalControls = always(() => !ui.current || ui.current.terminal);
export const replyForms = always(() => !ui.current || ui.current.answers);
export const attentionBadge = always(() => !ui.current || ui.current.attention);
export const taskBadge = always(() => !ui.current || ui.current.tasks);
export const memoryResults = always(() => !ui.current || ui.current.memory);
export const drawerExclusion = always(() => !ui.current || ui.current.drawers);
export const sidebarFocusBoundary = always(() => !ui.current || ui.current.sidebar);
export const activityFocusBoundary = always(() => !ui.current || ui.current.activity);
export const accessibleComposer = always(() => !ui.current || ui.current.composer);
export const protectedSettings = always(() => !ui.current || ui.current.secret);
export const guestOnly = always(() => !ui.current || ui.current.backend);
export const closableDialogs = always(() => !ui.current || ui.current.dialogs);
export const fitsViewport = always(() => !ui.current || ui.current.overflow);
export const connectionBanner = always(() => !ui.current || ui.current.offline);
export const replyOrSchedule = always(() => !ui.current || ui.current.schedule);
export const iconLabels = always(() => !ui.current || ui.current.labels);
export const singleComposerAction = always(() => !ui.current || ui.current.singleAction);
export const themeToggle = always(() => !ui.current || ui.current.theme);

export const safeSurfaces = always(() => !ui.current || ui.current.safeSurfaces);
export const chatTools = always(() => !ui.current || ui.current.tools);

export const projectSelection = always(() => !ui.current || ui.current.projectSelection);
export const singleProjectPanel = always(() => !ui.current || ui.current.projectPanel);
export const projectRecents = always(() => !ui.current || ui.current.projectRecents);
export const selectedSurfaceTab = always(() => !ui.current || ui.current.tabState);
export const oneSurfacePerTask = always(() => !ui.current || ui.current.uniqueSurfaces);
export const visibleProviderDestination = always(() => !ui.current || ui.current.destination);
export const conversationLinks = always(() => !ui.current || ui.current.conversationLinks);

export const noHiddenSchedule = always(() => !ui.current || ui.current.visibleTime);
export const connectionMenuState = always(() => !ui.current || ui.current.connections);
