/**
 * Apple Pencil 2 + M2 iPad Pro Interaction Suite — PencilTools coordinator.
 *
 * Feature areas live in acyclic ES modules under WebEngine/src/tools/:
 * 1. hover.js     — Progressive 3D Z-Depth Hover ("CSS X-Ray") + M2 tooltips + particle pointer
 * 2. drill.js     — Force-to-Drill (pressure-sensitive DOM tree peeling + Layer Stack picker)
 * 3. steering.js  — Azimuth + tilt live shader & radius scrubbing (45° snap + one-step undo)
 * 4. radial.js    — Double-Tap Spring Radial Palette (modal 6-slot ring + customizer)
 * 5. sketch.js    — Sketch-to-Real-DOM (240Hz ink -> Flexbox containers, splits & grids)
 * 6. agent.js     — Circle-to-Prompt lasso + local quick-action prompt runner
 * 7. pen.js       — Pen tool drawing/editing Bézier paths
 * 8. overlay.js   — Selection chrome, snap guides, X-Ray and live ink overlay
 * 9. vector-geometry.js — Pen coordinate/matrix helpers
 */

import * as hoverTools from './tools/hover.js';
import * as steeringTools from './tools/steering.js';
import * as radialTools from './tools/radial.js';
import * as drillTools from './tools/drill.js';
import * as sketchTools from './tools/sketch.js';
import * as agentTools from './tools/agent.js';
import * as overlayTools from './tools/overlay.js';
import * as penTools from './tools/pen.js';

export { RADIAL_ACTIONS } from './tools/radial.js';
export { canRemix } from './tools/overlay.js';

/** @typedef {import('./tools/types.js').ToolApp} ToolApp */
/** @typedef {import('./tools/types.js').PenState} PenState */
/** @typedef {import('./tools/types.js').DomNode} DomNode */
/** @typedef {import('./tools/types.js').HoverState} HoverState */
/** @typedef {import('./tools/types.js').DrillState} DrillState */
/** @typedef {import('./tools/types.js').SteeringState} SteeringState */
/** @typedef {import('./tools/types.js').RectBox} RectBox */
/** @typedef {import('./tools/types.js').SnapGuide} SnapGuide */
/** @typedef {import('./tools/types.js').StrokePoint} StrokePoint */
/** @typedef {import('./tools/types.js').Modifiers} Modifiers */
/** @typedef {Window & { webkit?: { messageHandlers?: { paperNative?: { postMessage(message: any): void } } } }} WebkitWindow */

export class PencilTools {
  /** @param {ToolApp} app */
  constructor(app) {
    /** @type {ToolApp} */
    this.app = app;
    /** @type {PenState | null} */
    this.pen = null; // The path being drawn or edited
    /** @type {string} */
    this.activeTool = 'select';
    /** @type {string[]} */
    this.radialSlots = radialTools.loadRadialSlots();
    /** @type {number} */
    this.hoveredRadialIdx = -1;
    /** @type {Modifiers} */
    this.modifiers = { shift: false, alt: false, agent: false };
    /** @type {StrokePoint[]} */
    this.strokePoints = [];
    /** @type {boolean} */
    this.isDrawing = false;
    /** @type {HoverState} */
    this.hoverState = { x: 0, y: 0, z: 0.28, alt: 46, az: 132, active: false, target: null };
    /** @type {number} */
    this.smoothZ = 0.28;
    /** @type {number} */
    this.displayMm = 3;
    /** @type {string} */
    this._lastHoverRenderKey = '';
    /** @type {DomNode | null} */
    this._lastHoverTarget = null;
    /** @type {DrillState} */
    this.drillState = { active: false, stack: [], level: 0, force: 0 };
    /** @type {RectBox | null} */
    this.draftRect = null;
    /** @type {RectBox | null} */
    this.marqueeRect = null;
    /** @type {HTMLElement[]} */
    this.multiSelected = [];
    /** @type {SnapGuide[]} */
    this.snapGuides = [];
    /** @type {DomNode | null} */
    this.lassoTarget = null;
    /** @type {number | null} */
    this.lastSnapAngle = null;
    /** @type {number} */
    this.lastAngleAudioTs = 0;
    /** @type {SteeringState | null} */
    this._steering = null;
    /** @type {boolean} */
    this._steeringBlocked = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this._drillHideTimer = undefined;
    /** @type {DOMRect | undefined} */
    this._cachedStageRect = undefined;
    /** @type {number | undefined} */
    this._stageRectTs = undefined;
    /** @type {number | undefined} */
    this._lastShaderHudTs = undefined;
    /** @type {HTMLCanvasElement | null} */
    this._particleCanvas = null;
  }

  /**
   * Plays a haptic micro-audio cue through the native iPad host when available.
   * @param {string} kind
   * @param {number} [step]
   * @returns {void}
   */
  emitAudio(kind, step = 0) {
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'microAudio', kind, step });
  }

  /**
   * Activates a tool, settles any running gesture, and syncs the tool rail and cursor.
   * @param {string} tool
   * @returns {void}
   */
  setTool(tool) {
    if (tool !== 'shader') this.finishSteering();
    if (tool !== 'pen') this.finishPen();
    this.activeTool = tool;
    if (tool !== 'select' && this.multiSelected.length) {
      this.multiSelected = [];
      document.getElementById('multiSelectBar')?.classList.add('hidden');
    }
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#toolRail .rail-tool[data-tool]')).forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    const stage = this.app.stageEl;
    stage.style.cursor = tool === 'hand' ? 'grab' : (['sketch', 'agent', 'pen'].includes(tool) ? 'crosshair' : 'default');
    this.hideRadial();
    if (tool === 'components') this.app.setLeftTab('components');
    if (tool === 'shader') {
      const sh = this.app.scene.selectedEl?.closest('[data-shader]') || this.app.worldEl.querySelector('[data-shader="fluted-glass"]');
      if (sh) this.app.scene.select(sh);
    }
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'toolChanged', tool });
    this.renderOverlay();
  }

  /**
   * Progressive 3D Z-Depth hover ("CSS X-Ray") plus M2 Pencil tooltips and shader steering.
   * @param {number} clientX
   * @param {number} clientY
   * @param {number} zOffset
   * @param {number} altitudeDeg
   * @param {number} azimuthDeg
   * @param {string} [phase]
   * @returns {void}
   */
  handleHover(clientX, clientY, zOffset, altitudeDeg, azimuthDeg, phase = 'moved') {
    hoverTools.handleHover(this, clientX, clientY, zOffset, altitudeDeg, azimuthDeg, phase);
  }

  /**
   * Closes the Layer Stack / Force-to-Drill popup and modal backdrop cleanly.
   * @returns {void}
   */
  closeDrillModal() {
    drillTools.closeDrillModal(this);
  }

  /**
   * Force-to-drill: pressure-sensitive DOM tree peeling with a manual Layer Stack picker.
   * @param {number} clientX
   * @param {number} clientY
   * @param {number} normForce
   * @param {string} phase
   * @param {boolean} [isManualHold]
   * @returns {void}
   */
  handleForceDrill(clientX, clientY, normForce, phase, isManualHold = false) {
    drillTools.handleForceDrill(this, clientX, clientY, normForce, phase, isManualHold);
  }

  /**
   * Maps Pencil azimuth and altitude into live shader/CSS scrubbing.
   * @param {Element | null | undefined} targetEl
   * @param {number} azimuthDeg
   * @param {number} altitudeDeg
   * @param {boolean} [lightweight]
   * @returns {void}
   */
  applyTiltAzimuthScrub(targetEl, azimuthDeg, altitudeDeg, lightweight = false) {
    steeringTools.applyTiltAzimuthScrub(this, targetEl, azimuthDeg, altitudeDeg, lightweight);
  }

  /** Writes the live angle/tilt into the DOM without ending the gesture. @returns {void} */
  syncSteering() {
    steeringTools.syncSteering(this);
  }

  /**
   * Ends the steering gesture, saving the final value and recording one undo step.
   * @param {{ passingBy?: boolean }} [options]
   * @returns {void}
   */
  finishSteering({ passingBy = false } = {}) {
    steeringTools.finishSteering(this, { passingBy });
  }

  /**
   * Undo/redo mid-gesture: settle it first, then ignore the still-hovering Pencil until it hovers afresh.
   * @param {{ discard?: boolean }} [options]
   * @returns {void}
   */
  interruptSteering({ discard = false } = {}) {
    steeringTools.interruptSteering(this, { discard });
  }

  /** Drops the steering gesture without touching the canvas. @returns {void} */
  cancelSteering() {
    steeringTools.cancelSteering(this);
  }

  /**
   * Persists a new 6-slot radial ring and redraws the items.
   * @param {string[]} slots
   * @returns {void}
   */
  saveRadialSlots(slots) {
    radialTools.saveRadialSlots(this, slots);
  }

  /** Restores the default 6-slot radial ring and redraws the editor. @returns {void} */
  resetRadialSlots() {
    radialTools.resetRadialSlots(this);
  }

  /** Renders the radial palette's action buttons. @returns {void} */
  renderRadialItems() {
    radialTools.renderRadialItems(this);
  }

  /**
   * Runs the selected radial action, closing the palette first.
   * @param {string} actionId
   * @returns {void}
   */
  executeRadialAction(actionId) {
    radialTools.executeRadialAction(this, actionId);
  }

  /** Renders the six slot selectors in the radial customizer. @returns {void} */
  renderRadialEditor() {
    radialTools.renderRadialEditor(this);
  }

  /** Switches the radial palette to its slot customizer. @returns {void} */
  openRadialEditor() {
    radialTools.openRadialEditor(this);
  }

  /**
   * Opens or closes the radial palette, or confirms the hovered wedge on a second double-tap.
   * @param {number} [clientX]
   * @param {number} [clientY]
   * @returns {void}
   */
  toggleRadial(clientX, clientY) {
    radialTools.toggleRadial(this, clientX, clientY);
  }

  /** Hides the radial palette, customizer, and backdrop. @returns {void} */
  hideRadial() {
    radialTools.hideRadial(this);
  }

  /**
   * Starts collecting a sketch/agent ink stroke.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {void}
   */
  beginStroke(clientX, clientY) {
    sketchTools.beginStroke(this, clientX, clientY);
  }

  /**
   * Appends a point to the active ink stroke.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {void}
   */
  appendStroke(clientX, clientY) {
    sketchTools.appendStroke(this, clientX, clientY);
  }

  /** Finishes the active ink stroke and dispatches it. @returns {void} */
  endStroke() {
    sketchTools.endStroke(this);
  }

  /**
   * Commits a native-host flat stroke coordinate list.
   * @param {number[] | null | undefined} flatCoords
   * @param {string} [toolOverride]
   * @returns {void}
   */
  commitNativeStroke(flatCoords, toolOverride) {
    sketchTools.commitNativeStroke(this, flatCoords, toolOverride);
  }

  /**
   * Runs a built-in quick action on the target. Returns whether anything changed.
   * @param {string} promptText
   * @returns {boolean}
   */
  runAgentPrompt(promptText) {
    return agentTools.runAgentPrompt(this, promptText);
  }

  /** Renders selection handles, X-Ray guides, and live ink strokes. @returns {void} */
  renderOverlay() {
    overlayTools.renderOverlay(this);
  }

  /**
   * Lets the particle shader under the pointer follow it, and lets go of the last one.
   * @param {number} [clientX]
   * @param {number} [clientY]
   * @param {Element | null} [overEl]
   * @returns {void}
   */
  updateParticlePointer(clientX, clientY, overEl = null) {
    hoverTools.updateParticlePointer(this, clientX, clientY, overEl);
  }

  /**
   * Begins or extends a pen path, or grabs a point/handle while editing.
   * @param {number} clientX
   * @param {number} clientY
   * @param {boolean} [breakSymmetry]
   * @returns {void}
   */
  penDown(clientX, clientY, breakSymmetry = false) {
    penTools.penDown(this, clientX, clientY, breakSymmetry);
  }

  /**
   * Moves the pen cursor, stretches the newest handle, or drags an anchor/handle.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {void}
   */
  penMove(clientX, clientY) {
    penTools.penMove(this, clientX, clientY);
  }

  /** Releases the current pen drag or edit gesture. @returns {void} */
  penUp() {
    penTools.penUp(this);
  }

  /** Aborts a pen stroke taken over by a pan or pinch gesture. @returns {void} */
  penAbort() {
    penTools.penAbort(this);
  }

  /** Keeps what has been drawn as an open path and stops editing. @returns {void} */
  finishPen() {
    penTools.finishPen(this);
  }

  /** Cancels the in-progress pen path or edit without committing it. @returns {void} */
  cancelPen() {
    penTools.cancelPen(this);
  }

  /** Takes back the last anchor of the path being drawn. @returns {boolean} */
  undoPenPoint() {
    return penTools.undoPenPoint(this);
  }

  /**
   * Handles pen keyboard shortcuts. Returns true when the key belonged to the path.
   * @param {KeyboardEvent} e
   * @returns {boolean}
   */
  penKey(e) {
    return penTools.penKey(this, e);
  }

  /**
   * Enters edit mode for the selected SVG path, if it has one.
   * @param {Element | null | undefined} svg
   * @returns {void}
   */
  editSelectedPath(svg) {
    penTools.editSelectedPath(this, svg);
  }

  /** Clears the canvas hover X-Ray and redraws the overlay if it was showing. @returns {void} */
  _clearHoverXRay() {
    hoverTools.clearHoverXRay(this);
  }

  /**
   * Sweeps the radial selection wedge based on Pencil position around the palette.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {void}
   */
  _updateRadialHover(clientX, clientY) {
    radialTools.updateRadialHover(this, clientX, clientY);
  }

  /**
   * @param {Element | null | undefined} el
   * @returns {HTMLCanvasElement | null}
   */
  _steerableCanvas(el) {
    return steeringTools.steerableCanvas(el);
  }

  /**
   * Starts recording a hover steering gesture on a shader element.
   * @param {Element | null | undefined} el
   * @returns {void}
   */
  _beginSteering(el) {
    steeringTools.beginSteering(this, el);
  }

  /**
   * Selects the layer at the center of an agent lasso and opens the prompt bar.
   * @param {StrokePoint[]} pts
   * @returns {void}
   */
  _finishAgentLasso(pts) {
    agentTools.finishAgentLasso(this, pts);
  }

  /**
   * Builds the SVG markup for the pen path, handles, anchors, and next-segment preview.
   * @param {DOMRect} sr
   * @returns {string}
   */
  _penOverlay(sr) {
    return overlayTools.penOverlay(this, sr);
  }

  /** Shows or hides the bottom pen bar according to the current pen mode. @returns {void} */
  _syncPenBar() {
    overlayTools.syncPenBar(this);
  }

  /**
   * Topmost named scene element under a point, excluding labels and shader canvases.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {DomNode | null}
   */
  _hitNode(clientX, clientY) {
    const els = document.elementsFromPoint(clientX, clientY);
    const hit = els.find((el) =>
      this.app.worldEl.contains(el) &&
      !el.classList.contains('ab-label') &&
      el.tagName !== 'CANVAS'
    );
    return hit instanceof HTMLElement || hit instanceof SVGElement ? hit : null;
  }
}
