// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ReactFlow, Background, MarkerType, Panel, getNodesBounds, getViewportForBounds, useReactFlow, useStore, useStoreApi, useUpdateNodeInternals, type Node, type NodeProps, type ReactFlowState, type Viewport } from '@xyflow/react';
import { isLendingComposition } from '@defi-workflow-engine/workflow-contracts';
import { composerActions, composerConnections, composerSummary } from '../domain/composer-presentation';
import { CANVAS_ROW, shownCanvasPositions } from '../domain/canvas-layout';
import { useWorkflow } from '../state/workflow-store';
import { useEstimateOwners } from '../state/estimate-owners';
import { useWorkflowNetworkCatalogs } from '../state/asset-catalog-store';
import { ComposerCard, type ComposerCardData } from './composer-card';
import { DarkSpotlight } from './dark-spotlight';
import { EditorHeadRow, useEditorStepper } from './editor-chrome';
import { stepRuntimeWorkflow } from '../domain/workflow-sequence';
import { WorkflowControl, CanvasStepActionContext, type CanvasStepAction } from './canvas-step-action';
import { CANVAS_BACKGROUND, CANVAS_GESTURES, CANVAS_PRO_OPTIONS, CanvasNavigator, CanvasWheelNavigation, CanvasWheelZoomContext } from './canvas-navigator';
import { CANVAS_EDGE_LABEL, edgeAccessibleLabel, edgeLabel } from './canvas-edge-style';
import { CANVAS_VISUAL_LABEL, canvasExecutionFor, edgeExecution, type CanvasEdgeVisual, type CanvasExecution } from '../domain/canvas-execution';

/** BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: a connection's stroke for its execution state (the existing neutral line while waiting). */
export const EDGE_STROKE: Readonly<Record<CanvasEdgeVisual, string>> = Object.freeze({ waiting: 'var(--edge-line)', active: 'var(--canvas-exec-active)',
  done: 'var(--canvas-exec-done)', attention: 'var(--canvas-exec-attention)', failed: 'var(--canvas-exec-failed)' });

const FIT_PADDING = { top: '32px', bottom: '136px', left: '32px', right: '32px' } as const;
/** BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: the fitted workflow always ends above the bottom controls, whatever their measured height (a step
 * note can add lines), so no control or note ever sits over a card at fit. */
const fitPadding = (controlsHeight: number) => ({ ...FIT_PADDING, bottom: `${Math.max(136, Math.ceil(controlsHeight) + 16)}px` as `${number}px` });
/** Keeps the round controls near their 40 px size when the graph is zoomed out, without reaching the row of cards below. */
export function NodeActions({ children }: { children: ReactNode }) {
  const scale = useStore((state: ReactFlowState) => Math.min(1.8, Math.max(1, 1 / state.transform[2])));
  return <div style={{ display: 'contents', '--action-scale': scale } as CSSProperties}>{children}</div>;
}
function InspectionCard({ id, data }: NodeProps) {
  // P04: under the card and part of its node, so it moves and scales with it and never covers its content or a connection's handle.
  const action = useContext(CanvasStepActionContext);
  return <><ComposerCard data={data as ComposerCardData}/>
    <NodeActions><WorkflowControl id={id}/>
    {action && action.nodeId === id && <div className="canvas-step-action nodrag nopan" data-step-action="">{action.control}</div>}</NodeActions></>;
}
const nodeTypes = { workflow: InspectionCard };
/**
 * P0 hotfix (readable cards on narrow screens): below this frame width the read-only graph reads top to bottom, one card per row, and the graph
 * grows with its steps (CSS `--canvas-steps`), so fitting it never shrinks a card to an unreadable size; the page scrolls once.
 */
export const NARROW_CANVAS_FRAME_PX = 720;
/** A Simulate card's height at full size, with room for its estimate (about 200 px at 1x). */
const READABLE_CARD_HEIGHT_PX = 220;
function useNarrowFrame(frame: { readonly current: HTMLElement | null }): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const update = () => setNarrow(current => { const next = element.clientWidth > 0 && element.clientWidth < NARROW_CANVAS_FRAME_PX; return next === current ? current : next; });
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [frame]);
  return narrow;
}

/**
 * APPV2 (owner decision of 2026-12-06): given by the V2 workspace, Simulate and Execute fit the whole workflow once when the stage is entered —
 * the same fit as below (bounds, padding, 0.35–1.1 zoom), in the room the stage card leaves — with a short animation from the view the person
 * just had (Create's remembered view, or the other stage's last view, `last`), and never again on their own, so zoom and pan stay free. They
 * neither write nor clear the view Create remembers, so Create opens where it was left. Only the viewport moves: no card position and no
 * workflow state changes. Absent (every existing page), the viewport behaves as before.
 */
export type StageViewport = { last: Viewport | null };
export const StageViewportContext = createContext<StageViewport | null>(null);
/** The entry fit's animation: short, and from the previous view, so it reads as the same Canvas settling into its stage. */
const ENTRY_FIT_MS = 320;
/** Viewport state is presentation only. Nodes, order, links and parameters come from the shared draft. */
function InspectionViewport({ onState, padding, stacked, entry, positions }: { onState: (value: 'pending' | 'fitted') => void; padding: ReturnType<typeof fitPadding>; stacked: boolean;
  positions: Record<string, { x: number; y: number }>;
  /** APPV2: fit once on entry (see `StageViewportContext`); null keeps the existing behaviour. */ entry: StageViewport | null }) {
  const store = useStoreApi();
  const { readCanvasViewport } = useWorkflow();
  const updateNodeInternals = useUpdateNodeInternals();
  const requestedMeasurement = useRef<string | null>(null);
  const ready = useStore((state: ReactFlowState) => state.panZoom !== null);
  const signature = useStore((state: ReactFlowState) => `${state.width}:${state.height}:` + [...state.nodeLookup.values()]
    .map(node => `${node.id}:${node.position.x}:${node.position.y}:${node.measured.width}:${node.measured.height}`).join('|'));
  const { setViewport, getViewport } = useReactFlow();
  // APPV2: the layout (`stacked` or not) the entry fit was made for; null until the stage's first fit.
  const entered = useRef<boolean | null>(null);
  // APPV2: the view this stage ends on (a fit, a zoom, a pan), for the next stage's entry.
  useLayoutEffect(() => () => { if (entry && entered.current !== null) entry.last = getViewport(); }, [entry, getViewport]);
  useLayoutEffect(() => {
    const state = store.getState();
    if (!ready || state.width <= 0 || state.height <= 0) { onState('pending'); return; }
    const nodes = [...state.nodeLookup.values()];
    const missing = nodes.filter(node => !node.measured.width || !node.measured.height);
    if (missing.length) {
      onState('pending');
      if (requestedMeasurement.current !== signature) {
        requestedMeasurement.current = signature;
        updateNodeInternals(missing.map(node => node.id));
      }
      return;
    }
    requestedMeasurement.current = null;
    if (nodes.length && entry) {
      // APPV2: once per stage (and again only if its layout changes between side by side and stacked): the whole workflow, fitted.
      if (entered.current !== stacked) {
        // On a breakpoint change React Flow can still report the old rows and the height left under an open Review.
        // Wait for its measured layout before consuming the one fit for this layout. The signature tracks both updates.
        const pane = state.domNode;
        if (!pane || state.width !== pane.offsetWidth || state.height !== pane.offsetHeight ||
          nodes.some(node => node.position.x !== positions[node.id]?.x || node.position.y !== positions[node.id]?.y)) {
          onState('pending');
          return;
        }
        const first = entered.current === null;
        entered.current = stacked;
        const fitted = getViewportForBounds(getNodesBounds(nodes), state.width, state.height, 0.35, 1.1, padding);
        // From the view just left: the other stage's, or Create's as it was on screen (the Canvas's full width, before the card).
        const full = state.domNode?.closest('.simulate-canvas-body')?.clientWidth ?? state.width;
        const from = !first || stacked ? null : entry.last ?? readCanvasViewport?.(full, state.height);
        entry.last = fitted;
        if (from) void setViewport(from, { duration: 0 }).then(() => setViewport(fitted, { duration: ENTRY_FIT_MS }));
        else void setViewport(fitted, { duration: 0 });
      }
    } else if (nodes.length) {
      // Set the viewport directly: controlled read-only nodes have no authoring change callback.
      const viewport = readCanvasViewport?.(state.width, state.height, stacked) ?? getViewportForBounds(getNodesBounds(nodes), state.width, state.height, 0.35, 1.1, padding);
      void setViewport(viewport, { duration: 0 });
    }
    onState('fitted');
  }, [ready, signature, setViewport, onState, store, updateNodeInternals, padding, readCanvasViewport, stacked, entry, positions]);
  return null;
}

/**
 * P0 hotfix (Simulate layout): `dock` is the Review (or the engineering Simulation Summary), docked INSIDE this frame — beside the graph when the
 * frame is wide enough for both at a readable card size, under it otherwise (a CSS container query on the frame, so the first paint is final and
 * no script measures the window). One frame, one page scroll: never a third column between the Canvas and the FloFi Assistant, never over a card.
 */
export function SimulateWorkflowCanvas({ workflowName, primaryAction, stage = 'simulate', dock, dockLabel = 'Review', foot = true, execution: executionInput = null, footNote = null, stepAction = null }: { workflowName: string; primaryAction?: ReactNode;
  stage?: 'simulate' | 'execute'; dock?: ReactNode;
  /**
   * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the execution of THIS workflow (its exact id and revision; anything else is ignored). The same
   * cards and connections then show each step's state; their content, positions and sizes are unchanged and no live quote is requested.
   */
  execution?: CanvasExecution | null;
  /** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): the step being executed and its one action, drawn under its card. */ stepAction?: CanvasStepAction | null;
  /** A short line the frame's caption shows while the execution is live (e.g. a restored run that sends nothing). */ footNote?: ReactNode;
  /** The frame's caption line ("Execution plan · Configured on the Canvas"); off where the docked Review already says what runs (board 06). */ foot?: boolean;
  /** The docked panel's landmark name; null when the docked content already names itself (e.g. Execute's status panel). */ dockLabel?: string | null }) {
  const { t: tr } = useLocale();
  const stepper = useEditorStepper();
  // APPV2: Create's wheel navigation here too (a mouse wheel zooms at the cursor); without V2, the wheel behaves as before.
  const wheelZoom = useContext(CanvasWheelZoomContext);
  // APPV2: this stage's view is its own (fitted on entry; Create's remembered view is read, never written or cleared, here).
  const entry = useContext(StageViewportContext);
  const { state, context, canvasLayout, reviewError, actionSetup, rememberCanvasViewport, forgetCanvasViewport, runtimeWorkflow, sequence } = useWorkflow();
  const workflow = state.workflow;
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P07): a step that spends an earlier one's delivery is simulated and signed bound to what was really
  // delivered. Its card reads that step, while it runs and once it is done, never the amount written before anything ran.
  const boundSteps = useMemo(() => new Map(stage === 'execute' && sequence ? sequence.steps.slice(0, sequence.cursor + 1).flatMap((step, index) => {
    const bound = !step.funding.length ? null : index === sequence.cursor ? sequence.fundingIssue ? null : runtimeWorkflow : stepRuntimeWorkflow(step, sequence.completed.slice(0, index), context).workflow;
    return bound ? [[step.nodeId, bound] as const] : [];
  }) : []), [stage, sequence?.steps, sequence?.cursor, sequence?.completed, sequence?.fundingIssue, runtimeWorkflow, context]);
  const actions = composerActions(workflow);
  const execution = canvasExecutionFor(executionInput, workflow);
  // BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002: the same official token catalogs as the Create Canvas (a listed token never reads "Token" here).
  const catalogs = useWorkflowNetworkCatalogs(workflow);
  const incomplete = Boolean(reviewError);
  const lending = isLendingComposition(workflow);
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P0-07): swap and bridge steps show the same shared live quote as Build (display only).
  const { evm: evmAccount, solana: solanaAccount } = useEstimateOwners();
  // BUILD-FLOFI-BUILDER-UX-002: the same flow placement as the Build Canvas, so a step keeps its place between Create and Simulate.
  const frame = useRef<HTMLElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const narrow = useNarrowFrame(frame) && !lending;
  const rememberView = useCallback((view: Viewport) => {
    // APPV2: a move here is this stage's own view (kept for the next stage's entry), never Create's remembered one.
    if (entry) { entry.last = view; return; }
    const pane = surface.current;
    if (pane) rememberCanvasViewport?.(view, pane.clientWidth, pane.clientHeight, narrow);
  }, [rememberCanvasViewport, narrow, entry]);
  const positions = useMemo(() => {
    if (narrow) return Object.fromEntries(composerActions(workflow).map((node, index) => [node.nodeId, { x: 0, y: index * CANVAS_ROW }]));
    const setup = actionSetup ? canvasLayout?.[actionSetup.id] : undefined;
    return shownCanvasPositions(composerActions(workflow), canvasLayout ?? {}, { lending: isLendingComposition(workflow), occupied: setup ? [setup] : [] });
  }, [workflow, canvasLayout, actionSetup, narrow]);
  const nodes = useMemo<Node[]>(() => { void catalogs; return incomplete ? [] : composerActions(workflow).map((node, index) => {
    const step = execution?.nodes[node.nodeId];
    const name = tr('Step {0}: {1}', index + 1, tr(composerSummary(workflow, node, context).action));
    const own = boundSteps.get(node.nodeId), bound = own?.nodes.find(entry => entry.nodeId === node.nodeId), source = own && bound ? own : workflow;
    return { id: node.nodeId, type: 'workflow', ariaLabel: step && step.visual !== 'waiting' ? `${name} · ${tr(CANVAS_VISUAL_LABEL[step.visual])}` : name,
    position: positions[node.nodeId]!,
    data: { composer: true, inspection: true, step: index + 1, selected: false, vertical: lending || narrow,
      summary: composerSummary(source, bound ?? node, context),
      ...execution ? { execution: step ?? { visual: 'waiting', phase: null, text: { key: 'Waiting', args: [] } }, quoteFrozen: !bound } : {},
      // P0 workflow execution: Execute shows the same per-step quote as Create and Simulate (keyed by the step alone, so it is the cached answer,
      // not a new one), marked as an estimate or as expired — never a blank '—' for a value FloFi already knows. Signing never uses it.
      // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: while the workflow executes here, every card keeps the estimate it shows and asks for no new
      // one (`quoteFrozen`): the execution view adds no quote traffic. The Build Canvas keeps live estimates on steps still waiting.
      ...['asset.swap.exact-input', 'asset.bridge'].includes(node.actionType) ? { estimateWorkflow: source, estimateNodeId: node.nodeId,
        estimateOwner: node.chainId.startsWith('solana:') ? solanaAccount : evmAccount, estimateEvmOwner: evmAccount, estimateSolanaOwner: solanaAccount } : {} } };
  }); }, [workflow, boundSteps, context, positions, incomplete, lending, narrow, evmAccount, solanaAccount, tr, execution,
    // `catalogs` (read above): a token catalog registered since the last render renames its token on the cards.
    catalogs]);
  // BUILD-FLOFI-BUILDER-UX-002: the same link labels as the Build Canvas, so a link reads the same between Create and Simulate.
  const edges = useMemo(() => incomplete ? [] : composerConnections(workflow).map(({ id, source, target, label }) => {
    // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the same connection, colored by its dependency's record (never by position or order).
    const visual = execution ? edgeExecution(execution, source, target) : 'waiting';
    return { id, source, target, type: 'default', animated: false, label: tr(edgeLabel(label)), ariaLabel: tr(edgeAccessibleLabel(label)),
      ...execution ? { className: `canvas-execution-edge canvas-execution-edge-${visual}`, data: { execution: visual } } : {},
      markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11, color: EDGE_STROKE[visual] },
      style: { stroke: EDGE_STROKE[visual], strokeWidth: visual === 'waiting' ? 1.5 : 2 }, ...CANVAS_EDGE_LABEL };
  }), [workflow, incomplete, tr, execution]);
  const [viewport, setViewport] = useState<'pending' | 'fitted'>('pending');
  const controls = useRef<HTMLDivElement>(null);
  const [controlsHeight, setControlsHeight] = useState(0);
  useLayoutEffect(() => {
    const element = controls.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setControlsHeight(height => Math.abs(height - element.offsetHeight) < 1 ? height : element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const padding = useMemo(() => fitPadding(controlsHeight), [controlsHeight]);
  // P0 hotfix (readable cards): the fit keeps the bottom controls (a step note, a reason, the primary action) clear of the cards, so a frame that
  // grows with its content (docked Review or narrow) is never shorter than those controls plus its rows of cards at full size.
  const docked = Boolean(dock);
  // One row of cards beside each other; a narrow frame stacks one card per row (CANVAS_ROW apart).
  const rows = narrow ? Math.max(1, nodes.length) : 1;
  const surfaceStyle = useMemo<CSSProperties | undefined>(() => docked || narrow
    ? { minHeight: `${parseInt(padding.bottom, 10) + parseInt(padding.top, 10) + (rows - 1) * CANVAS_ROW + READABLE_CARD_HEIGHT_PX}px` } : undefined, [docked, narrow, padding, rows]);
  return <CanvasStepActionContext.Provider value={stepAction}><section ref={frame} className={`canvas simulate-canvas simulation-workflow-canvas panel ${lending ? 'simulation-lending-canvas' : ''}`} aria-label={tr(stage === 'execute' ? 'Execution plan' : 'Workflow simulation')}
    data-docked={dock ? '' : undefined} data-steps={nodes.length} data-narrow={narrow ? '' : undefined} data-execution={execution ? execution.settled ? 'settled' : 'live' : undefined}
    style={{ '--canvas-steps': nodes.length } as CSSProperties}>
    {/* BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2/C2): the same Editor header as Create — name, step count and the stage indicator — on every stage. */}
    {/* UX-02: the shared Editor header row (identity · centred stage indicator · end column), so the indicator never moves between stages. */}
    {stepper ? <div className="canvas-head editor-frame-head editor-head"><EditorHeadRow workflowName={workflowName} steps={actions.length} stepper={stepper}/></div>
      : <div className="canvas-head"><div className="canvas-head-main"><h2>{workflowName === 'Your Workflow' ? tr('Your Workflow') : workflowName}</h2>
        <span className="revision">{tr(actions.length === 1 ? '1 step' : '{0} steps', actions.length)}</span></div></div>}
    <div className="simulate-canvas-body">
    <div ref={surface} className="flow-surface simulate-flow-surface" style={surfaceStyle} role="region" aria-label={tr(stage === 'execute' ? 'Execution workflow graph' : 'Simulation workflow graph')} data-viewport={viewport}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} minZoom={0.35} maxZoom={1.4}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}
        deleteKeyCode={null} fitViewOptions={{ padding }} {...CANVAS_GESTURES} proOptions={CANVAS_PRO_OPTIONS} onMoveEnd={(event, view) => { if (event) rememberView(view); }}>
        <InspectionViewport onState={setViewport} padding={padding} stacked={narrow} entry={entry} positions={positions}/>
        {wheelZoom && <CanvasWheelNavigation onViewportChange={rememberView}/>}
        <Background {...CANVAS_BACKGROUND}/>
        <DarkSpotlight/>
        {/* BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: one bottom control group laid out by the flow, never by offsets against each other: the
            Canvas navigator on its own centred line, then Back to the Canvas immediately left of the primary action, bottom-right. A step note
            takes its own line above the buttons, so no width, locale or note can make the navigator and the actions overlap. */}
        <Panel ref={controls} position="bottom-right" className="simulation-canvas-controls">
          <CanvasNavigator embedded fitViewOptions={{ padding }} compactBelow={1024} onViewportChange={rememberView} onFit={() => { if (!entry) forgetCanvasViewport?.(narrow); }}/>
          {primaryAction && <div className={`canvas-primary-action simulation-canvas-actions${execution ? ' execution-lifecycle-actions' : ''}`}>{primaryAction}</div>}
        </Panel>
      </ReactFlow>
      {nodes.length === 0 && <div className="simulation-workflow-empty"><strong>{tr(incomplete ? 'Check your workflow' : 'Add an action to your workflow')}</strong><p>{tr(incomplete ? stage === 'execute' ? 'Complete its configuration on the Canvas before executing.' : 'Complete its configuration on the Canvas before simulating.' : stage === 'execute' ? 'Create a workflow in the Editor first.' : 'Create your strategy on the Canvas, then return here to simulate it.')}</p></div>}
    </div>
    {dock && (dockLabel ? <aside className="canvas-review-dock" aria-label={tr(dockLabel)}>{dock}</aside> : <div className="canvas-review-dock">{dock}</div>)}
    </div>
    {foot && <div className="canvas-foot"><span>{tr(execution ? execution.settled ? 'Execution result' : 'Live execution' : stage === 'execute' ? 'Execution plan' : 'Workflow preview')}</span>
      {execution && footNote ? <span className="canvas-execution-note">{footNote}</span> : <span>{tr("Configured on the Canvas")}</span>}</div>}
  </section></CanvasStepActionContext.Provider>;
}
