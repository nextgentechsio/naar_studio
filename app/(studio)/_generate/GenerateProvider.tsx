"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  buildGenerationInputs,
  schemaDefaults,
  type Schema,
} from "@/app/(studio)/_generate/fields";
import { errorMessage, fetchJson, logRequestError } from "@/lib/client/http";
import { cancelGeneration, type GenerationDetail } from "@/lib/client/data";
import { currentElements } from "@/lib/client/elements";
import { uploadToLibrary } from "@/lib/client/library";
import { checkVideo, cropVideoAt, fitVideoAt, resizeVideo } from "@/lib/client/resize-video";
import { cropImageAt, parseRatio } from "@/lib/client/crop-image";
import {
  CROP_IMAGE_FIELDS,
  cropsToAspectRatio,
  videoCropField,
  videoLimitsFor,
} from "@/lib/higgsfield/models";
import { expandMentions } from "@/lib/element-mentions";
import { uploadHiggsfieldInput, uploadInputFile } from "@/lib/client/upload";
import type { ModelKind } from "@/lib/replicate/catalog";
import type { BrowsableModel } from "@/lib/replicate/models";
import { useStudio } from "@/app/(studio)/_components/StudioProvider";

// --------------------------------------------------
// GENERATE STATE
//
// Mounted in the studio layout, not the Generate page,
// so a half-filled form and a running generation keep
// going while the user looks at History or Expenses.
// The server also finishes runs on its own (see
// reconcilePending), so closing the tab loses nothing.
//
// One instance per provider (Replicate, Higgsfield,
// ElevenLabs), each
// with its own form and run. useGenerate() reads the
// Replicate one, or the one an <ActiveGenerate> picks
// (the Higgsfield page), so the same page and fields
// work for both.
// --------------------------------------------------

export type GenerateProviderId = "replicate" | "higgsfield" | "elevenlabs";

// Where each provider loads a model's settings and
// starts runs; both answer in the same shapes
const ENDPOINTS: Record<GenerateProviderId, { schema: string; generate: string }> = {
  replicate: { schema: "/api/models/schema", generate: "/api/generate" },
  higgsfield: {
    schema: "/api/higgsfield/models/schema",
    generate: "/api/higgsfield/generate",
  },
  elevenlabs: {
    schema: "/api/elevenlabs/models/schema",
    generate: "/api/elevenlabs/generate",
  },
};

// --------------------------------------------------
// THE FORM SURVIVES A REFRESH
//
// What's entered (project, model and every input,
// including uploaded files' URLs) is kept in this
// browser per account and provider, and put back when
// the page loads again. Clear erases it. Uploads still
// in progress and the run's result aren't kept.
// --------------------------------------------------

const draftKey = (provider: GenerateProviderId, userId: string) => `generate-draft:${provider}:${userId}`;
const SAVE_DELAY_MS = 300;

function readSavedDraft(key: string): Draft | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Draft>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      project: typeof parsed.project === "string" ? parsed.project : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
      inputs: parsed.inputs && typeof parsed.inputs === "object" && !Array.isArray(parsed.inputs) ? parsed.inputs : {},
    };
  } catch {
    return null;
  }
}

function writeSavedDraft(key: string, draft: Draft | null) {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {
    // Private mode or full: the form just won't survive a refresh
  }
}

// Only local (blob:) file previews can't be kept; inputs
// hold uploaded URLs, so they can
const isKeepable = (value: unknown) => !(typeof value === "string" && value.startsWith("blob:"));

const POLL_INTERVAL_MS = 2000;
// Long videos can sit in a provider's queue for well over
// 15 minutes (Higgsfield runs of 35–60 minutes have
// succeeded), so the page keeps watching for an hour,
// checking less often as the wait grows
const POLL_TIMEOUT_MS = 60 * 60 * 1000;

function pollDelay(elapsedMs: number): number {
  if (elapsedMs < 5 * 60 * 1000) return POLL_INTERVAL_MS;
  if (elapsedMs < 15 * 60 * 1000) return 5000;
  return 10_000;
}
const MAX_CONSECUTIVE_POLL_ERRORS = 10;
// The form values with @name mentions spelled out
// (lib/element-mentions.ts)
async function withElements(values: Record<string, unknown>) {
  const prompt = values.prompt;
  if (typeof prompt !== "string" || !prompt.includes("@")) return values;

  return { ...values, prompt: expandMentions(prompt, await currentElements()) };
}

// Same as /api/upload (Replicate's per-file limit)
const MAX_FILE_BYTES = 100 * 1024 * 1024;

export type SearchModel = BrowsableModel;

export type Prediction = {
  id: string;
  status: string;
  output?: unknown;
  error?: string | null;
  costUsd?: number | null;
  metrics?: {
    predict_time?: number;
    total_time?: number;
    cost?: number;
  };
};

export type GenerationResult = {
  prediction: Prediction;
  costUsd: number | null;
  // What the run was started with (the form may change
  // after)
  inputs?: Record<string, unknown>;
};

function validCost(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

// The server prices runs from our table; older payload
// shapes are still accepted.
function predictionCost(
  prediction: (Prediction & { cost?: unknown }) | undefined,
  fallback?: unknown
): number | null {
  return (
    validCost(prediction?.costUsd) ??
    validCost(prediction?.cost) ??
    validCost(prediction?.metrics?.cost) ??
    validCost(fallback)
  );
}

export type PendingUpload = {
  // Local object URL; once uploaded it becomes the
  // file's entry in filePreviews, so the preview stays put
  preview: string;
  // 0–100, or null when the upload can't report progress
  progress: number | null;
};

type ChooseModelOptions = {
  // Keeps the id in the search box, so the search
  // doesn't re-run for the previous query
  fromSearch?: boolean;
  // Values to apply over the schema defaults
  presetInputs?: Record<string, unknown>;
};

export type Draft = {
  project: string;
  model: string;
  inputs: Record<string, unknown>;
};

type GenerateContextValue = {
  provider: GenerateProviderId;

  // Project (by name; blank until the user picks one)
  project: string;
  setProject: (name: string) => void;

  // Model
  model: string;
  chooseModel: (id: string, options?: ChooseModelOptions) => void;
  // "Run again" from History: same project, model and
  // settings, ready to tweak and run
  loadDraft: (draft: Draft) => void;
  // A run's link (?run=<id>): its project, model and
  // settings in the form, and its result in the output.
  // project: the run's project, or blank when it's no
  // longer active.
  openRun: (detail: GenerationDetail, project: string) => void;
  catalogFilter: ModelKind | "all";
  setCatalogFilter: (filter: ModelKind | "all") => void;
  showOtherModels: boolean;
  toggleOtherModels: () => void;
  search: string;
  setSearch: (query: string) => void;
  searchResults: SearchModel[];
  // The query those results are for: until it matches
  // what's typed, a search is still pending
  searchResultsFor: string;
  searching: boolean;

  // Inputs
  schema: Schema;
  schemaLoading: boolean;
  inputs: Record<string, unknown>;
  updateInput: (key: string, value: unknown) => void;
  // Back to the model's defaults; what was kept for a
  // refresh goes too
  clearForm: () => void;
  // Something is entered beyond the defaults
  dirty: boolean;
  // Local previews of uploaded images, by uploaded URL
  filePreviews: Record<string, string>;
  // What happened to an uploaded file on the way (e.g. a
  // video resized for the model), by uploaded URL
  fileNotes: Record<string, string>;
  removeImage: (key: string, index: number) => void;
  uploading: Record<string, number>;
  // Files still uploading, shown from a local preview
  pendingUploads: Record<string, PendingUpload[]>;
  // multiple: add to the field's list (default: images
  // do, a video or audio replaces the field's one file)
  uploadFile: (key: string, file: File, multiple?: boolean) => void;

  // Run
  generating: boolean;
  // While Generate prepares inputs first (e.g. "Resizing
  // video…"); empty otherwise
  preparing: string;
  result: GenerationResult | null;
  // When the current run succeeded (ms timestamp), for the
  // loader's landing animation; null otherwise
  finishedAt: number | null;
  error: string;
  setError: (message: string) => void;
  generate: () => void;
  // Stops the running run on its platform (to save its
  // cost); true while asking
  cancel: () => void;
  canceling: boolean;
};

// The one useGenerate() reads
const GenerateContext = createContext<GenerateContextValue | null>(null);

// Every instance, by provider
const StoreContexts: Record<
  GenerateProviderId,
  React.Context<GenerateContextValue | null>
> = {
  replicate: createContext<GenerateContextValue | null>(null),
  higgsfield: createContext<GenerateContextValue | null>(null),
  elevenlabs: createContext<GenerateContextValue | null>(null),
};

export function GenerateProvider({
  provider = "replicate",
  children,
}: {
  provider?: GenerateProviderId;
  children: React.ReactNode;
}) {
  const endpoints = ENDPOINTS[provider];
  const { projects, currentUser } = useStudio();

  const [selectedProject, setProject] = useState("");

  // Starts blank so the user must pick a project. Also
  // resets to blank if the chosen project is archived or
  // renamed meanwhile.
  const project = projects.some((item) => item.name === selectedProject)
    ? selectedProject
    : "";

  const [model, setModel] = useState("");
  const [catalogFilter, setCatalogFilter] = useState<ModelKind | "all">(
    "all"
  );
  const [showOtherModels, setShowOtherModels] = useState(false);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<SearchModel[]>([]);
  const [searchResultsFor, setSearchResultsFor] = useState("");
  const [searching, setSearching] = useState(false);

  const [schema, setSchema] = useState<Schema>({});
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [inputs, setInputs] = useState<Record<string, unknown>>({});
  const [filePreviews, setFilePreviews] = useState<Record<string, string>>(
    {}
  );
  const [fileNotes, setFileNotes] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState<Record<string, number>>({});
  const [pendingUploads, setPendingUploads] = useState<
    Record<string, PendingUpload[]>
  >({});

  const [generating, setGenerating] = useState(false);
  const [preparing, setPreparing] = useState("");
  const [result, setResult] = useState<GenerationResult | null>(null);
  const [finishedAt, setFinishedAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [canceling, setCanceling] = useState(false);

  // Ignore schema responses for a model that is no
  // longer selected (fast clicking between models)
  const latestModelRef = useRef("");
  // Bumped on every model change: uploads that finish
  // afterwards belong to the old form and are dropped
  const formEpochRef = useRef(0);
  // Bumped on every run: an older run's polling stops and
  // can't touch the newer result or error
  const runRef = useRef(0);
  // Numbers each model-settings load (see chooseModel)
  const schemaLoadRef = useRef(0);
  // Cropped copies already uploaded, by "<image url>|<ratio>",
  // so running again doesn't upload them again
  const croppedRef = useRef(new Map<string, string>());
  // Latest model search; older responses are ignored
  const searchSeqRef = useRef(0);

  // --------------------------------------------------
  // MODEL SEARCH ("Use another Replicate model")
  // --------------------------------------------------

  useEffect(() => {
    const query = search.trim();

    if (!query || query === model) return;

    // State is only set inside the timer callback
    const timer = setTimeout(async () => {
      const seq = ++searchSeqRef.current;
      const isLatest = () => seq === searchSeqRef.current;

      setSearching(true);
      setError("");

      try {
        const data = await fetchJson<{ models?: SearchModel[] }>(
          `/api/models/search?q=${encodeURIComponent(query)}`
        );

        if (isLatest()) {
          setSearchResults(Array.isArray(data.models) ? data.models : []);
          setSearchResultsFor(query);
        }
      } catch (err) {
        logRequestError(err);
        if (isLatest()) {
          setSearchResults([]);
          setSearchResultsFor(query);
          setError("Unable to search models.");
        }
      } finally {
        if (isLatest()) setSearching(false);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [search, model]);

  // --------------------------------------------------
  // SELECT MODEL + LOAD ITS SCHEMA
  // --------------------------------------------------

  const clearPreviews = useCallback(() => {
    setFilePreviews((previous) => {
      Object.values(previous).forEach((url) => URL.revokeObjectURL(url));

      return {};
    });
    setFileNotes({});
  }, []);

  const chooseModel = useCallback(
    (id: string, options: ChooseModelOptions = {}) => {
      // Clicking the selected model again keeps the form
      if (
        id === latestModelRef.current &&
        !options.presetInputs &&
        !options.fromSearch
      ) {
        return;
      }

      latestModelRef.current = id;
      formEpochRef.current += 1;
      runRef.current += 1;

      setModel(id);
      setUploading({});
      setSearch(options.fromSearch ? id : "");
      setSearchResults([]);
      setResult(null);
      setFinishedAt(null);
      setPendingUploads({});
      setError("");
      clearPreviews();

      if (!id) {
        setSchema({});
        setInputs({});
        setSchemaLoading(false);
        return;
      }

      setSchemaLoading(true);
      // Only the latest load counts: choosing the same model
      // twice (a kept form, then a run's link) must not let
      // the first answer put back the first one's settings
      const load = ++schemaLoadRef.current;
      const current = () => latestModelRef.current === id && schemaLoadRef.current === load;

      fetchJson<{ inputSchema?: Schema }>(
        `${endpoints.schema}?model=${encodeURIComponent(id)}`
      )
        .then((data) => {
          if (!current()) return;

          const modelSchema = data.inputSchema ?? {};

          setSchema(modelSchema);
          // Presets only fill fields this model still has
          const preset = Object.fromEntries(
            Object.entries(options.presetInputs ?? {}).filter(
              ([key]) => key in modelSchema
            )
          );

          setInputs({ ...schemaDefaults(id, modelSchema), ...preset });
        })
        .catch((err) => {
          if (!current()) return;

          logRequestError(err);
          setSchema({});
          setInputs({});
          // The server's reason when it gave one (e.g. a
          // rejected API key), not just "it failed"
          setError(errorMessage(err, "Unable to load model settings."));
        })
        .finally(() => {
          if (current()) setSchemaLoading(false);
        });
    },
    [clearPreviews, endpoints]
  );

  const loadDraft = useCallback(
    (draft: Draft) => {
      setProject(draft.project);
      chooseModel(draft.model, { presetInputs: draft.inputs });
    },
    [chooseModel]
  );

  // ---------- Kept across refreshes ----------

  const savedKey = draftKey(provider, currentUser.id);

  // Put back what was entered last time (once, on load)
  // (after mount: the server render has no saved form)
  const restoredRef = useRef("");
  useEffect(() => {
    if (restoredRef.current === savedKey) return;
    const timer = setTimeout(() => {
      restoredRef.current = savedKey;
      const saved = readSavedDraft(savedKey);
      if (!saved) return;
      if (saved.model) loadDraft(saved);
      else if (saved.project) setProject(saved.project);
    }, 0);
    return () => clearTimeout(timer);
  }, [savedKey, loadDraft]);

  // Save what's entered, a moment after it changes. Not
  // while a model's settings are still loading (the
  // inputs are in between), and never an empty form (so
  // the first render can't wipe a saved one).
  useEffect(() => {
    if (schemaLoading) return;
    if (!model && !selectedProject && !Object.keys(inputs).length) return;
    const timer = setTimeout(() => {
      const keepable = Object.fromEntries(Object.entries(inputs).filter(([, value]) => isKeepable(value)));
      writeSavedDraft(savedKey, { project: selectedProject, model, inputs: keepable });
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [savedKey, selectedProject, model, inputs, schemaLoading]);

  // Back to the model's defaults, and nothing kept
  const clearForm = useCallback(() => {
    formEpochRef.current += 1;
    setInputs(model ? schemaDefaults(model, schema) : {});
    setUploading({});
    setPendingUploads({});
    setError("");
    clearPreviews();
    writeSavedDraft(savedKey, null);
  }, [model, schema, clearPreviews, savedKey]);

  // Anything entered beyond the model's defaults
  const dirty =
    Boolean(model) &&
    !schemaLoading &&
    JSON.stringify(inputs) !== JSON.stringify(schemaDefaults(model, schema));

  // --------------------------------------------------
  // INPUTS + UPLOADS
  // --------------------------------------------------

  const updateInput = useCallback((key: string, value: unknown) => {
    setInputs((previous) => ({ ...previous, [key]: value }));
  }, []);

  const removeImage = useCallback(
    (key: string, index: number) => {
      const value = inputs[key];
      const images = Array.isArray(value) ? value : value ? [value] : [];

      // Its local preview is freed by the effect below
      setInputs((previous) => ({
        ...previous,
        [key]: images.filter((_, i) => i !== index),
      }));
    },
    [inputs]
  );

  // Free the local copy of files no input points at any
  // more (removed or replaced). Their entries stay until
  // the form resets, but nothing looks them up.
  useEffect(() => {
    const used = new Set(
      Object.values(inputs).flatMap((value) =>
        Array.isArray(value) ? value.map(String) : [String(value)]
      )
    );

    Object.entries(filePreviews).forEach(([url, preview]) => {
      if (!used.has(url)) URL.revokeObjectURL(preview);
    });
  }, [inputs, filePreviews]);

  const uploadFile = useCallback(
    async (key: string, file: File, multiple?: boolean) => {
      const isMedia =
        file.type.startsWith("video/") || file.type.startsWith("audio/");
      const appends = multiple ?? !isMedia;

      if (file.size > MAX_FILE_BYTES) {
        setError("Files must be 100 MB or smaller.");
        return;
      }

      const epoch = formEpochRef.current;
      const sameForm = () => epoch === formEpochRef.current;

      // Per-field upload counter drives the "Uploading…" state
      setUploading((previous) => ({
        ...previous,
        [key]: (previous[key] ?? 0) + 1,
      }));
      setError("");

      // Shown right away from the local file, with progress
      const preview = URL.createObjectURL(file);
      let kept = false;

      const updatePending = (
        change: (list: PendingUpload[]) => PendingUpload[]
      ) => {
        if (!sameForm()) return;

        setPendingUploads((previous) => ({
          ...previous,
          [key]: change(previous[key] ?? []),
        }));
      };

      updatePending((list) => [...list, { preview, progress: null }]);

      try {
        const onProgress = (percent: number | null) =>
          updatePending((list) =>
            list.map((item) =>
              item.preview === preview ? { ...item, progress: percent } : item
            )
          );

        // Videos a model would refuse for their size are
        // resized first (Seedance: lib/higgsfield/models.ts).
        // The ring shows resizing, then uploading.
        let sending = file;
        let note = "";
        const limits =
          provider === "higgsfield" && file.type.startsWith("video/")
            ? videoLimitsFor(model)
            : null;

        if (limits) {
          const check = await checkVideo(file, limits);
          if (check.action === "refuse") throw new Error(check.error);

          if (check.action === "resize") {
            sending = await resizeVideo(file, check.width, check.height, (percent) =>
              onProgress(Math.round(percent / 2))
            );
            note = `Resized from ${check.from.width}×${check.from.height} to ${check.width}×${check.height} so this model accepts it`;
          }
        }

        const uploadProgress = (percent: number | null) =>
          onProgress(limits && note && percent !== null ? 50 + Math.round(percent / 2) : percent);

        // Saved to the user's library for reuse. Without
        // one (no Blob on the server), Higgsfield runs read
        // their files from Higgsfield's own storage.
        const url =
          (await uploadToLibrary(sending, uploadProgress)) ??
          (await (provider === "higgsfield" ? uploadHiggsfieldInput : uploadInputFile)(
            sending,
            uploadProgress
          ));

        // The user switched models meanwhile: this file
        // belongs to the old form
        if (!sameForm()) return;

        // The uploaded file keeps the same local preview,
        // so it doesn't reload or flash
        kept = true;
        setFilePreviews((previous) => ({ ...previous, [url]: preview }));
        if (note) setFileNotes((previous) => ({ ...previous, [url]: note }));

        // One file per field (a video, an audio track)
        if (!appends) {
          updateInput(key, url);
          return;
        }

        // A list (images, or a model's several videos):
        // appended
        setInputs((previous) => {
          const current = previous[key];
          const images = Array.isArray(current)
            ? current
            : current
              ? [current]
              : [];

          return { ...previous, [key]: [...images, url] };
        });
      } catch (err) {
        logRequestError(err);
        if (sameForm()) {
          setError(errorMessage(err, "Unable to upload the file."));
        }
      } finally {
        if (!kept) URL.revokeObjectURL(preview);
        updatePending((list) => list.filter((item) => item.preview !== preview));

        // A model change already reset the counters
        if (sameForm()) {
          setUploading((previous) => ({
            ...previous,
            [key]: Math.max(0, (previous[key] ?? 1) - 1),
          }));
        }
      }
    },
    [updateInput, provider, model]
  );

  // --------------------------------------------------
  // POLLING
  // --------------------------------------------------

  const pollPrediction = useCallback((predictionId: string, run: number) => {
    // Stop eventually so a stuck or missing prediction
    // doesn't hit the API every 2s forever.
    const startedAt = Date.now();
    let consecutiveErrors = 0;
    // The output is showing; only the saved copy and the
    // exact cost are still to come
    let shown = false;

    // A newer run (or model change) took over
    const stale = () => run !== runRef.current;

    // Give up, leaving a clear end state instead of a
    // spinner that never stops
    function stopPolling(message: string) {
      // The result is already on screen: just stop
      if (stale() || shown) return;

      setError(message);
      setResult((previous) =>
        previous?.prediction.id === predictionId
          ? {
              ...previous,
              prediction: { ...previous.prediction, status: "unknown" },
            }
          : previous
      );
    }

    function scheduleNext() {
      const elapsed = Date.now() - startedAt;

      if (elapsed > POLL_TIMEOUT_MS) {
        stopPolling(
          "Stopped checking here after an hour. The run is still tracked: its result and cost will appear in History when it finishes."
        );
        return;
      }

      setTimeout(poll, pollDelay(elapsed));
    }

    function handlePollError() {
      consecutiveErrors++;

      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        stopPolling(
          "Stopped checking: the prediction status could not be fetched. Check History for the final result."
        );
        return;
      }

      scheduleNext();
    }

    async function poll() {
      if (stale()) return;

      try {
        const data = await fetchJson<{
          prediction?: Prediction;
          costUsd?: number | null;
          // Succeeded; the server is still saving the output
          // and working out the exact cost
          finalizing?: boolean;
        }>(`/api/predictions/${encodeURIComponent(predictionId)}`);

        const prediction = data.prediction;

        if (!prediction) {
          handlePollError();
          return;
        }

        consecutiveErrors = 0;
        const settled = prediction.status === "succeeded" && !data.finalizing;
        // Read now: the updater below runs later
        const alreadyShown = shown;

        setResult((previous) =>
          // Ignore if the user started over meanwhile
          previous?.prediction.id === predictionId
            ? {
                // Once showing, keep the same object: the output
                // mustn't reload while it plays
                prediction: alreadyShown ? previous.prediction : prediction,
                // Settled: the recorded cost, even when unknown
                costUsd: settled
                  ? predictionCost(prediction, data.costUsd)
                  : (predictionCost(prediction, data.costUsd) ?? previous.costUsd),
              }
            : previous
        );

        if (prediction.status === "succeeded" && !shown) {
          shown = true;
          setFinishedAt(Date.now());
        }

        if (
          settled ||
          prediction.status === "failed" ||
          prediction.status === "canceled"
        ) {
          return;
        }

        scheduleNext();
      } catch (err) {
        logRequestError(err, "Prediction polling error");
        handlePollError();
      }
    }

    setTimeout(poll, 1500);
  }, []);


  // --------------------------------------------------
  // GENERATE
  // --------------------------------------------------

  const generate = useCallback(async () => {
    const run = ++runRef.current;

    setError("");
    setResult(null);

    if (!project) {
      setError("Please select a project.");
      return;
    }

    if (!model) {
      setError("Please select a model.");
      return;
    }

    setGenerating(true);

    try {
      // Videos already in the form that this model would
      // refuse for their size are resized and swapped in
      // first (new uploads were resized on the way in)
      let values = inputs;
      const limits = provider === "higgsfield" ? videoLimitsFor(model) : null;
      const upload = async (file: File) =>
        (await uploadToLibrary(file)) ?? (await uploadHiggsfieldInput(file));

      if (limits) {
        const notes: Record<string, string> = {};

        for (const [key, value] of Object.entries(inputs)) {
          if (!/video_urls?$/.test(key)) continue;

          const list = Array.isArray(value) ? value.map(String) : value ? [String(value)] : [];
          const fitted = [...list];

          for (const [index, url] of list.entries()) {
            if (!/^https?:\/\//.test(url)) continue;
            const result = await fitVideoAt(url, limits, upload, setPreparing);
            if (!result) continue;
            fitted[index] = result.url;
            notes[result.url] = result.note;
          }

          if (fitted.some((url, index) => url !== list[index])) {
            values = { ...values, [key]: Array.isArray(value) ? fitted : fitted[0] };
          }
        }

        if (values !== inputs && run === runRef.current) {
          setInputs(values);
          setFileNotes((previous) => ({ ...previous, ...notes }));
        }
        setPreparing("");
      }

      // An aspect ratio for a model that has none: image to
      // video crops its start and end frames to it, video
      // edit/extend its input video. Only what's sent
      // changes; the form keeps the originals, so another
      // ratio crops from the full picture.
      let sending = values;
      const ratio = String(values.aspect_ratio ?? "");
      const videoField = provider === "higgsfield" ? videoCropField(model, schema) : null;
      const cropFields =
        provider !== "higgsfield" || !parseRatio(ratio)
          ? []
          : cropsToAspectRatio(model, schema)
            ? CROP_IMAGE_FIELDS
            : videoField
              ? [videoField]
              : [];

      const crop = async (url: string) => {
        if (!/^https?:\/\//.test(url)) return url;

        const cacheKey = `${url}|${ratio}`;
        let cropped = croppedRef.current.get(cacheKey);

        if (cropped === undefined) {
          const result = videoField
            ? await cropVideoAt(url, ratio, limits, upload, setPreparing)
            : await cropImageAt(url, ratio, upload, setPreparing);
          cropped = result?.url ?? url;
          croppedRef.current.set(cacheKey, cropped);
        }
        return cropped;
      };

      // A form upload is a list: its first file is the one
      // that sets the shape (the rest are references)
      for (const key of cropFields) {
        const value = values[key];

        if (typeof value === "string" && value) {
          sending = { ...sending, [key]: await crop(value) };
        } else if (Array.isArray(value) && typeof value[0] === "string") {
          sending = { ...sending, [key]: [await crop(value[0]), ...value.slice(1)] };
        }
      }
      setPreparing("");

      // The user changed model meanwhile
      if (run !== runRef.current) return;

      const data = await fetchJson<{
        prediction?: Prediction;
        costUsd?: number | null;
        tracking?: { predictionId?: string };
      }>(endpoints.generate, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project,
          model,
          inputs: buildGenerationInputs(await withElements(sending)),
        }),
      });

      const predictionId =
        data.tracking?.predictionId || data.prediction?.id || "";

      if (!data.prediction || !predictionId) {
        throw new Error("The run didn't start. Please try again.");
      }

      // The user changed model while this was starting
      if (run !== runRef.current) return;

      setResult({
        prediction: { ...data.prediction, id: predictionId },
        costUsd: predictionCost(data.prediction, data.costUsd),
        inputs: sending,
      });

      pollPrediction(predictionId, run);
    } catch (err) {
      logRequestError(err);
      if (run === runRef.current) {
        setError(errorMessage(err, "Generation failed."));
      }
    } finally {
      setGenerating(false);
      setPreparing("");
    }
  }, [project, model, schema, inputs, pollPrediction, endpoints, provider]);

  // --------------------------------------------------
  // OPEN A RUN BY ITS LINK
  //
  // From our own record, not the platform: a finished run
  // shows its saved output and recorded cost at once. One
  // still going is followed like a fresh run.
  // --------------------------------------------------

  const openRun = useCallback(
    (detail: GenerationDetail, runProject: string) => {
      // The form kept from last time mustn't replace it
      restoredRef.current = savedKey;
      // Also starts a new run number and empties the output
      loadDraft({ project: runProject, model: detail.model, inputs: detail.inputs });
      const run = runRef.current;
      const finished = ["succeeded", "failed", "canceled"].includes(detail.status);

      setResult({
        prediction: {
          id: detail.id,
          status: finished ? detail.status : "starting",
          output: finished ? (detail.outputUrl ?? detail.replicateOutputUrl) : null,
          error: detail.error,
          ...(detail.predictTime !== null && { metrics: { predict_time: detail.predictTime } }),
        },
        costUsd: detail.costUsd,
        inputs: detail.inputs,
      });

      if (!finished) pollPrediction(detail.id, run);
    },
    [savedKey, loadDraft, pollPrediction]
  );

  // --------------------------------------------------
  // CANCEL (lib/generation-cancel.ts)
  // --------------------------------------------------

  const cancel = useCallback(async () => {
    const id = result?.prediction.id;
    if (!id || canceling) return;

    const run = runRef.current;
    setCanceling(true);
    setError("");

    try {
      const status = await cancelGeneration(id);

      if (status === "canceled" && run === runRef.current) {
        // Polling stops at "canceled"; show it now
        setResult((previous) =>
          previous?.prediction.id === id
            ? { prediction: { ...previous.prediction, status: "canceled", output: null }, costUsd: null }
            : previous
        );
      }
      // Finished first: polling shows the result
    } catch (err) {
      logRequestError(err);
      if (run === runRef.current) setError(errorMessage(err, "Couldn't cancel this run."));
    } finally {
      setCanceling(false);
    }
  }, [result, canceling]);

  const value: GenerateContextValue = {
    provider,
    project,
    setProject,
    model,
    chooseModel,
    loadDraft,
    openRun,
    catalogFilter,
    setCatalogFilter,
    showOtherModels,
    toggleOtherModels: () => setShowOtherModels((open) => !open),
    search,
    setSearch,
    searchResults,
    searchResultsFor,
    searching,
    schema,
    schemaLoading,
    inputs,
    updateInput,
    clearForm,
    dirty,
    filePreviews,
    fileNotes,
    removeImage,
    uploading,
    pendingUploads,
    uploadFile,
    generating,
    preparing,
    result,
    finishedAt,
    error,
    setError,
    generate,
    cancel,
    canceling,
  };

  const Store = StoreContexts[provider];

  return (
    <Store.Provider value={value}>
      {provider === "replicate" ? (
        <GenerateContext.Provider value={value}>
          {children}
        </GenerateContext.Provider>
      ) : (
        children
      )}
    </Store.Provider>
  );
}

export function useGenerate(): GenerateContextValue {
  const value = useContext(GenerateContext);

  if (!value) {
    throw new Error("useGenerate must be used inside <GenerateProvider>");
  }

  return value;
}

// A specific provider's state, e.g. to "Run again" a
// Higgsfield run from History
export function useGenerateStore(provider: GenerateProviderId): GenerateContextValue {
  const value = useContext(StoreContexts[provider]);

  if (!value) {
    throw new Error(`No <GenerateProvider provider="${provider}"> mounted`);
  }

  return value;
}

// Makes useGenerate() inside read this provider's state
export function ActiveGenerate({
  provider,
  children,
}: {
  provider: GenerateProviderId;
  children: React.ReactNode;
}) {
  return (
    <GenerateContext.Provider value={useGenerateStore(provider)}>
      {children}
    </GenerateContext.Provider>
  );
}
