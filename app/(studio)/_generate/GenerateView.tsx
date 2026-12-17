"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useGenerate } from "@/app/(studio)/_generate/GenerateProvider";
import { useStudio } from "@/app/(studio)/_components/StudioProvider";
import { useApiData } from "@/app/(studio)/_components/useApiData";
import HiggsfieldModelBrowser from "@/app/(studio)/_generate/HiggsfieldModelBrowser";
import HiggsfieldModelPicker, {
  HiggsfieldVariants,
} from "@/app/(studio)/_generate/HiggsfieldModelPicker";
import ProjectAvatar from "@/app/components/ProjectAvatar";
import { Icon } from "@/app/components/ui/Icon";
import {
  NAAR_LOADER_LAND_MS,
  NaarLoader,
} from "@/app/components/ui/NaarLoader";
import {
  Alert,
  Badge,
  Button,
  cx,
  EmptyState,
  Field,
  formatCost,
  inputClass,
  Spinner,
  textareaClass,
} from "@/app/components/ui/primitives";
import { errorMessage, fetchJson, logRequestError } from "@/lib/client/http";
import { fetchActiveProjects, fetchGeneration } from "@/lib/client/data";
import {
  downloadOutput,
  getOutputType,
  getOutputUrls,
} from "@/lib/client/outputs";
import {
  findCatalogModel,
  KIND_LABELS,
  MODEL_CATALOG,
} from "@/lib/replicate/catalog";
import {
  CROP_ASPECT_RATIOS,
  cropsToAspectRatio,
  higgsfieldPriceHint,
  higgsfieldPriceKind,
  videoCropField,
  type HiggsfieldModel,
} from "@/lib/higgsfield/models";
import {
  elevenLabsCostUsd,
  elevenLabsPriceHint,
  elevenLabsPriceIsExact,
  findElevenLabsModel,
} from "@/lib/elevenlabs/models";
import { calculateReplicateCost } from "@/lib/replicate/cost";
import { canManageProjects } from "@/lib/auth/roles";
import {
  ASPECT_RATIOS,
  buildGenerationInputs,
  fieldGroup,
  orderSchemaFields,
} from "./fields";
import AddToElementDialog from "@/app/(studio)/elements/AddToElementDialog";
import SaveToLibraryButton from "./SaveToLibraryButton";
import ModelBrowserDialog from "./ModelBrowserDialog";
import { MediaDetails } from "./MediaCaption";
import MediaPreviewDialog, { type MediaPreview } from "./MediaPreviewDialog";
import OutputMedia from "./OutputMedia";
import PastAudio from "./PastAudio";
import UpscaleDraft, { DRAFT_RESOLUTION, isUpscalableDraft } from "./UpscaleDraft";
import PromptInput from "./PromptInput";
import SchemaField from "./SchemaField";


// Seedance's mode for changing an existing video
const SEEDANCE_VIDEO_EDIT = "bytedance/seedance-2.5/video-edit";

// --------------------------------------------------
// GENERATE PAGE
//
// One screen, two panels, no page scroll on laptops and
// up: Inputs on the left (project + model, prompt,
// settings, and a pinned cost + Generate bar) and the
// Output on the right. Only the prompt grows to fill
// the space and scrolls inside itself; long settings
// scroll inside the Inputs panel. Phones stack the two
// panels and scroll normally. State lives in
// GenerateProvider (studio layout).
// --------------------------------------------------

// Model dropdown groups, in this order
const MODEL_KINDS = ["image", "video", "upscale"] as const;

// The Higgsfield and ElevenLabs pages' model lists (and
// whether the server has credentials); Replicate's is the
// catalog in this file
type ListedModels = { enabled: boolean; models: HiggsfieldModel[] };

const noModels = () => Promise.resolve<ListedModels>({ enabled: true, models: [] });

const PROVIDER_NAMES = { replicate: "Replicate", higgsfield: "Higgsfield", elevenlabs: "ElevenLabs" } as const;
// What an admin sets for each to work
const PROVIDER_KEYS = { replicate: "REPLICATE_API_TOKEN", higgsfield: "HF_CREDENTIALS", elevenlabs: "ELEVENLABS_API_KEY" } as const;

// Wait for typing to pause before asking Higgsfield
const QUOTE_DELAY_MS = 500;

export default function GenerateView() {
  const { currentUser, projects: projectList } = useStudio();

  const {
    provider,
    project,
    setProject,
    model,
    chooseModel,
    schema,
    schemaLoading,
    inputs,
    updateInput,
    clearForm,
    dirty,
    uploading,
    generating,
    preparing,
    result,
    finishedAt,
    error,
    setError,
    openRun,
    generate,
    cancel,
    canceling,
  } = useGenerate();

  const projects = projectList.map((item) => item.name);
  // Bumped by Clear: the text fields keep their own copy
  // of what's typed (so the cursor never jumps), so the
  // form is drawn afresh to show the cleared values
  const [clears, setClears] = useState(0);

  const [browsing, setBrowsing] = useState(false);
  const [addingToElement, setAddingToElement] = useState(false);
  // The output open full size, and which one
  const [viewing, setViewing] = useState<{ preview: MediaPreview; index: number } | null>(null);
  const outputTiles = useRef<(HTMLDivElement | null)[]>([]);
  // When a run succeeds, the loader's balls land on the n
  // and rest there before the output appears. A run that finished before
  // this page opened counts as landed (no replay on return).
  const [landedFor, setLandedFor] = useState<number | null>(() => finishedAt);
  const landing = finishedAt !== null && landedFor !== finishedAt;

  useEffect(() => {
    if (!landing) return;
    const timer = setTimeout(
      () => setLandedFor(finishedAt),
      NAAR_LOADER_LAND_MS,
    );
    return () => clearTimeout(timer);
  }, [landing, finishedAt]);

  // Phones (stacked panels): bring the output into view
  // when a run starts. On wider screens it's already there.
  const outputRef = useRef<HTMLElement>(null);
  const runId = result?.prediction.id;

  useEffect(() => {
    if (runId) {
      outputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, [runId]);

  // ---------- The run's link (?run=<id>) ----------
  // Opening /replicate?run=<id> (or /higgsfield, /elevenlabs)
  // puts that run's project, model and settings back in
  // the form and shows its result, on any device. The
  // address follows the run on screen, so it can be
  // bookmarked or copied straight from the address bar.

  const router = useRouter();
  // Until the linked run is in, the address keeps it
  const openingRun = useRef(false);
  const [linkCopied, setLinkCopied] = useState(false);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("run");
    // Already on screen (e.g. back from another page)
    if (!id || id === runId) return;

    openingRun.current = true;
    let cancelled = false;

    Promise.all([fetchGeneration(id), fetchActiveProjects()])
      .then(([detail, active]) => {
        if (cancelled) return;
        const runProvider = detail.provider ?? "replicate";

        // A link to another platform's run: its own page
        if (runProvider !== provider) {
          if (["replicate", "higgsfield", "elevenlabs"].includes(runProvider)) {
            router.replace(`/${runProvider}?run=${encodeURIComponent(id)}`);
          } else {
            setError("This run was made outside the Generate pages, so it can't be opened here. Find it in History.");
          }
          return;
        }

        const projectActive = active.some((item) => item.name === detail.project);
        openRun(detail, projectActive ? detail.project : "");

        if (!projectActive) {
          setError(`"${detail.project}" is archived or renamed. Choose a project to run this again.`);
        } else if (detail.outputExpired) {
          setError("This run's saved output was deleted after the retention period. Its settings are filled in to run it again.");
        }
      })
      .catch((err) => {
        logRequestError(err);
        if (!cancelled) {
          setError("This run's link couldn't be opened: the run may have been deleted, or it isn't yours to see.");
        }
      })
      .finally(() => {
        openingRun.current = false;
      });

    return () => {
      cancelled = true;
      openingRun.current = false;
    };
    // Once, when the page opens with a link
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The address names the run on screen (or none)
  useEffect(() => {
    if (openingRun.current) return;
    const url = new URL(window.location.href);
    if ((url.searchParams.get("run") ?? undefined) === runId) return;
    if (runId) url.searchParams.set("run", runId);
    else url.searchParams.delete("run");
    window.history.replaceState(window.history.state, "", url);
  }, [runId]);

  async function copyRunLink() {
    if (!runId) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/${provider}?run=${encodeURIComponent(runId)}`);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      setError("Couldn't copy the link. Copy it from the address bar instead.");
    }
  }

  // ---------- Provider ----------
  // Same page for every platform; only the model list,
  // prices and wording differ. Higgsfield and ElevenLabs
  // list their own models; Replicate uses the catalog.

  const isHiggsfield = provider === "higgsfield";
  const isElevenLabs = provider === "elevenlabs";
  const isListed = isHiggsfield || isElevenLabs;
  const providerName = PROVIDER_NAMES[provider];

  const listed = useApiData(
    isListed ? `${provider}:models` : "listed:none",
    isListed ? () => fetchJson<ListedModels>(`/api/${provider}/models`) : noModels,
    `Unable to load ${providerName}'s models.`
  );
  const listedModels = listed.data?.models ?? [];
  const listedModel = isListed
    ? listedModels.find((item) => item.id === model)
    : undefined;
  // Known only once the list arrives
  const notSetUp = isListed && listed.data?.enabled === false;

  const catalogModel =
    model && !isListed ? findCatalogModel(model) : undefined;

  // Has a price, so runs get an estimate and cost
  const priceKind = isHiggsfield && model ? higgsfieldPriceKind(model) : null;
  const priced = isHiggsfield
    ? Boolean(model) && priceKind !== "unreported"
    : isElevenLabs
      ? Boolean(model && findElevenLabsModel(model))
      : Boolean(catalogModel);

  const has = (key: string) =>
    Object.prototype.hasOwnProperty.call(schema, key);

  const hasPrompt = has("prompt");

  // No aspect_ratio input: the start image (image to
  // video) or the input video (edit/extend) is cropped to
  // the chosen one before the run (GenerateProvider)
  const cropsImages = isHiggsfield && cropsToAspectRatio(model, schema);
  const cropsVideo = isHiggsfield && !cropsImages && videoCropField(model, schema) !== null;

  const hasAspectRatio =
    model === "google/nano-banana-2" || has("aspect_ratio") || cropsImages || cropsVideo;

  const hasResolution = model === "google/nano-banana-2" || has("resolution");

  const aspectRatioOptions = cropsImages
    ? ["match_input_image", ...CROP_ASPECT_RATIOS]
    : cropsVideo
      ? ["match_input_video", ...CROP_ASPECT_RATIOS]
      : (schema.aspect_ratio?.enum ?? ASPECT_RATIOS);
  const aspectRatio = aspectRatioOptions.includes(String(inputs.aspect_ratio))
    ? String(inputs.aspect_ratio)
    : aspectRatioOptions[0];

  const resolutionOptions = schema.resolution?.enum ?? ["1K", "2K", "4K"];

  // Draft: a quick, cheap test run at 480p on Higgsfield
  // video models that offer it (like Higgsfield's own
  // "Draft" button). It's just the 480p setting, so it
  // always matches the Resolution menu; turning it off
  // goes back to the resolution chosen before.
  const draftAvailable =
    isHiggsfield &&
    listedModel?.output === "video" &&
    has("resolution") &&
    resolutionOptions.includes(DRAFT_RESOLUTION);
  const draft = draftAvailable && inputs.resolution === DRAFT_RESOLUTION;

  // Seedance Reference to video makes a new video; with a
  // video given, a prompt that changes it ("replace the
  // person…") is refused ("interpreted as video
  // editing"). Video edit does that: offer to move the
  // form over, files and prompt included.
  const referenceVideos =
    isHiggsfield && /^bytedance\/seedance-[\d.]+\/reference-to-video$/.test(model)
      ? (Array.isArray(inputs.video_urls) ? inputs.video_urls : [inputs.video_urls]).filter(
          (url): url is string => typeof url === "string" && url !== "",
        )
      : [];
  const editRefused = /interpreted as video editing/i.test(result?.prediction.error ?? "");

  function switchToVideoEdit() {
    const [main, ...rest] = referenceVideos;
    chooseModel(SEEDANCE_VIDEO_EDIT, {
      presetInputs: {
        prompt: inputs.prompt,
        video_url: main,
        video_urls: rest,
        image_urls: inputs.image_urls,
        audio_urls: inputs.audio_urls,
        resolution: inputs.resolution,
        bitrate_mode: inputs.bitrate_mode,
        generate_audio: inputs.generate_audio,
      },
    });
  }
  const fullResolution = useRef<string | null>(null);

  function setDraft(on: boolean) {
    if (on) {
      fullResolution.current = String(inputs.resolution ?? "");
      updateInput("resolution", DRAFT_RESOLUTION);
      return;
    }

    const previous = fullResolution.current;
    const fallback =
      [String(schema.resolution?.default ?? ""), "720p"].find(
        (value) => value !== DRAFT_RESOLUTION && resolutionOptions.includes(value),
      ) ?? resolutionOptions.find((value) => value !== DRAFT_RESOLUTION);
    updateInput(
      "resolution",
      previous && previous !== DRAFT_RESOLUTION && resolutionOptions.includes(previous)
        ? previous
        : fallback,
    );
  }

  const orderedFields = orderSchemaFields(schema);

  const mediaFields = orderedFields.filter(
    ([key, field]) => fieldGroup(key, field) === "media",
  );
  const mainFields = orderedFields.filter(
    ([key, field]) => fieldGroup(key, field) === "main",
  );
  const advancedFields = orderedFields.filter(
    ([key, field]) => fieldGroup(key, field) === "advanced",
  );

  // ---------- Cost preview ----------
  // Replicate: the same price table the server uses after
  // the run. Higgsfield: its own quote for these inputs
  // (exact), or for metered models a 16:9 estimate; asked
  // for once the settings stop changing. Either way priced
  // from exactly the inputs Generate will send.

  const quoteKey =
    isHiggsfield && model && priced && !schemaLoading
      ? JSON.stringify({ model, inputs: buildGenerationInputs(inputs) })
      : "";
  const [quote, setQuote] = useState<{ key: string; costUsd: number | null } | null>(null);

  useEffect(() => {
    if (!quoteKey) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      let costUsd: number | null = null;
      try {
        costUsd = (
          await fetchJson<{ costUsd: number | null }>("/api/higgsfield/estimate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: quoteKey,
          })
        ).costUsd;
      } catch {
        // Shown as "no quote"; the run still records its cost
      }
      if (!cancelled) setQuote({ key: quoteKey, costUsd });
    }, QUOTE_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [quoteKey]);

  const quoting = Boolean(quoteKey) && quote?.key !== quoteKey;
  // Higgsfield's quote is the price, as is ElevenLabs' for
  // speech (billed by the text); estimates aren't
  const exactQuote = isElevenLabs ? Boolean(model) && elevenLabsPriceIsExact(model) : priceKind === "quoted";

  let estimate: number | null = null;

  if (isHiggsfield) {
    estimate = quote?.key === quoteKey ? quote.costUsd : null;
  } else if (isElevenLabs) {
    estimate = model && !schemaLoading ? elevenLabsCostUsd(model, inputs) : null;
  } else if (model && priced && !schemaLoading) {
    try {
      estimate = calculateReplicateCost(model, {
        status: "succeeded",
        input: buildGenerationInputs(inputs),
      });
    } catch {
      estimate = null;
    }
  }

  const estimateDetail = [
    isElevenLabs && exactQuote && typeof inputs.prompt === "string"
      ? `${inputs.prompt.length.toLocaleString()} characters`
      : "",
    inputs.resolution ? String(inputs.resolution) : "",
    inputs.duration ? `${inputs.duration}s` : "",
    inputs.quality ? `${inputs.quality} quality` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  // ---------- Readiness ----------

  const uploadsInFlight = Object.values(uploading).some((count) => count > 0);

  const missing = [
    notSetUp && `ask an admin to set up ${providerName}`,
    !project && "choose a project",
    !model && "choose a model",
    uploadsInFlight && "wait for uploads to finish",
  ].filter(Boolean) as string[];

  const canGenerate = missing.length === 0 && !generating && !schemaLoading;

  // ---------- Output ----------

  const status = result?.prediction.status;
  const isRunning =
    generating ||
    status === "starting" ||
    status === "processing" ||
    status === "queued";

  const outputUrls = getOutputUrls(result?.prediction.output);

  const predictTime = result?.prediction.metrics?.predict_time;

  const projectHint = !projects.length
    ? canManageProjects(currentUser)
      ? "No projects yet. Create one in Admin › Projects."
      : "No projects yet. Ask an admin to create one."
    : undefined;

  // ---------- Loader messages ----------
  // What is being made, from the model while it runs, and
  // from the actual output once it's ready

  const makingMedia: "image" | "video" | "audio" | null = listedModel
    ? listedModel.output
    : catalogModel
      ? catalogModel.kind === "video" || /video/i.test(model)
        ? "video"
        : "image"
      : null;

  // Before the run starts (e.g. a video being resized)
  const makingTitle = preparing
    ? preparing
    : !makingMedia
      ? "Generating…"
      : catalogModel?.kind === "upscale"
        ? `Upscaling your ${makingMedia}…`
        : `Creating your ${makingMedia}…`;

  const makingNote = preparing
    ? "This model needs a different video size, so it's being fixed first. It takes about as long as the video; please keep this tab open."
    : makingMedia === "video"
      ? "Videos can take a few minutes. You can leave this page; it's saved to History."
      : makingMedia === "audio"
        ? "Speech and sounds take a few seconds; songs can take a minute or two. It's also saved to History."
        : makingMedia === "image"
          ? "Images usually take a few seconds. It's also saved to History."
          : "You can leave this page; the result is saved to History.";

  // What the model makes, for links that don't say (saved
  // copies, e.g. ElevenLabs' audio, have no file extension)
  const outputHint = listedModel ? `${listedModel.output}/*` : null;

  const readyType =
    outputUrls.length > 0 ? getOutputType(outputUrls[0], outputHint) : makingMedia;
  const readyNoun =
    readyType === "video" ? "video" : readyType === "audio" ? "audio" : "image";
  const readyTitle =
    outputUrls.length > 1
      ? `Your ${outputUrls.length} ${readyNoun}s are ready!`
      : readyType
        ? `Your ${readyNoun} is ready!`
        : "Ready!";

  function download(url: string, filename: string) {
    downloadOutput(url, filename).catch((err) => {
      console.error("DOWNLOAD ERROR:", err);
      setError(errorMessage(err, "Download failed"));
    });
  }

  const outputFilename = (index: number) =>
    outputUrls.length > 1
      ? `generation-${result!.prediction.id}-${index + 1}`
      : `generation-${result!.prediction.id}`;

  // Pictures and videos open full size, growing out of
  // their tile; a run's several outputs step with ‹ ›
  const viewable = outputUrls.flatMap((url, index) => {
    const kind = getOutputType(url, outputHint);
    return kind === "image" || kind === "video"
      ? [{ src: url, kind, alt: `Generated output ${index + 1}`, at: index, origin: () => outputTiles.current[index]?.getBoundingClientRect() ?? null }]
      : [];
  });

  function openOutput(index: number) {
    const tile = outputTiles.current[index];
    const item = viewable.find((entry) => entry.at === index);
    if (!tile || !item) return;
    const element = tile.querySelector<HTMLImageElement | HTMLVideoElement>("img, video");
    const width = element instanceof HTMLVideoElement ? element.videoWidth : (element?.naturalWidth ?? 0);
    const height = element instanceof HTMLVideoElement ? element.videoHeight : (element?.naturalHeight ?? 0);
    if (element instanceof HTMLVideoElement) element.pause();
    setViewing({
      preview: { src: item.src, kind: item.kind, alt: item.alt, origin: tile.getBoundingClientRect(), width: width || 16, height: height || 9 },
      index: viewable.indexOf(item),
    });
  }

  const panelClass =
    "flex min-w-0 flex-col rounded-xl border border-line bg-surface shadow-card lg:min-h-0";
  const smallLabel = "mb-1.5 block text-xs font-medium text-fg-muted";

  return (
    <>
      <h1 className="sr-only">{isListed ? providerName : "Generate"}</h1>

      {/* Fills the screen between the top bar and the
          footer on laptops and up: 3.5rem top bar + 3rem
          page padding + 2.5rem footer (AppFooter) */}
      <div className="flex flex-col gap-4 lg:grid lg:h-[calc(100dvh-9rem)] lg:grid-cols-2 lg:gap-5">
        {/* ================= INPUTS ================= */}
        <section aria-label="Inputs" className={panelClass}>
          {/* Project + model */}
          <div className="grid gap-3 border-b border-line p-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="generate-project" className={smallLabel}>
                Project{" "}
                <span className="text-danger" aria-hidden>
                  *
                </span>
              </label>
              <div className="flex items-center gap-2">
                <ProjectAvatar
                  name={project}
                  imageUrl={
                    projectList.find((item) => item.name === project)?.imageUrl
                  }
                  size={36}
                />
                {/* The project is easy to miss and every run's
                    cost goes to it: a laser light in Google's
                    colours runs round the select's edge */}
                <div className="ui-laser h-10 min-w-0 flex-1 rounded-lg">
                  <select
                    id="generate-project"
                    required
                    value={project}
                    onChange={(event) => setProject(event.target.value)}
                    className={cx(
                      inputClass,
                      "h-full rounded-md border-0 bg-[var(--menu)]!",
                      !project && "text-fg-subtle",
                    )}
                  >
                    <option value="" disabled>
                      Select project
                    </option>
                    {projects.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {/* Lined up under the select (avatar 36px + gap) */}
              {projectHint && (
                <p className="mt-1.5 pl-11 text-xs text-warning">
                  {projectHint}
                </p>
              )}
            </div>

            {isListed ? (
              <HiggsfieldModelPicker
                model={model}
                models={listedModels}
                loading={listed.loading}
                onChoose={chooseModel}
                // ElevenLabs' short list needs no search
                onBrowse={isHiggsfield ? () => setBrowsing(true) : undefined}
                priceHint={isElevenLabs ? elevenLabsPriceHint : undefined}
              />
            ) : (
              <div className="min-w-0">
                <label htmlFor="generate-model" className={smallLabel}>
                  Model{" "}
                  <span className="text-danger" aria-hidden>
                    *
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  <span
                    className={cx(
                      "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
                      model
                        ? "border-accent bg-accent text-on-accent"
                        : "border-line bg-sunken text-fg-subtle",
                    )}
                    aria-hidden
                  >
                    <Icon
                      name={
                        catalogModel
                          ? catalogModel.kind === "upscale"
                            ? "upscale"
                            : catalogModel.kind
                          : "sparkles"
                      }
                      size={16}
                    />
                  </span>
                  <select
                    id="generate-model"
                    required
                    value={model}
                    onChange={(event) => chooseModel(event.target.value)}
                    className={cx(
                      inputClass,
                      "min-w-0",
                      !model && "text-fg-subtle",
                    )}
                  >
                    <option value="" disabled>
                      Select model
                    </option>
                    {MODEL_KINDS.map((kind) => (
                      <optgroup key={kind} label={KIND_LABELS[kind]}>
                        {MODEL_CATALOG.filter((item) => item.kind === kind).map(
                          (item) => (
                            <option key={item.id} value={item.id}>
                              {item.label} · {item.priceHint}
                            </option>
                          ),
                        )}
                      </optgroup>
                    ))}
                    {/* Picked in "Browse all models" */}
                    {model && !catalogModel && (
                      <optgroup label="Other Replicate model">
                        <option value={model}>{model} · unpriced</option>
                      </optgroup>
                    )}
                  </select>
                </div>
                {/* Under the select: what the chosen model is, and
                    the way to any other Replicate model */}
                <div className="mt-1.5 flex min-w-0 items-center justify-between gap-3 pl-11 text-xs">
                  <p
                    className={cx(
                      "min-w-0 truncate",
                      catalogModel ? "text-fg-subtle" : "text-warning",
                    )}
                    title={
                      catalogModel
                        ? `${catalogModel.vendor} · ${catalogModel.summary}`
                        : model
                          ? "Replicate doesn't report this model's cost, so its runs are recorded as unpriced in Expenses."
                          : undefined
                    }
                  >
                    {catalogModel
                      ? `${catalogModel.vendor} · ${catalogModel.summary}`
                      : model
                        ? "Unpriced: no cost on file"
                        : ""}
                  </p>
                  <button
                    type="button"
                    onClick={() => setBrowsing(true)}
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-accent hover:underline"
                  >
                    <Icon name="search" size={12} />
                    Browse all models
                  </button>
                </div>
              </div>
            )}

            {/* Under both pickers: this model's other
                versions (some take uploads) */}
            {isListed && (
              <HiggsfieldVariants
                model={model}
                models={listedModels}
                onChoose={chooseModel}
                className="sm:col-span-2"
              />
            )}
          </div>

          {/* Settings: the prompt takes all spare height */}
          <div className="@container flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
            {notSetUp ? (
              <Alert tone="warning">
                <p className="font-medium">{providerName} isn&apos;t set up on the server</p>
                <p className="mt-0.5 text-xs opacity-90">
                  An admin needs to add {PROVIDER_KEYS[provider]} to the server&apos;s
                  environment.
                </p>
              </Alert>
            ) : isListed && listed.error && !listedModels.length ? (
              <Alert>{listed.error}</Alert>
            ) : !model ? (
              <EmptyState
                compact
                icon={isHiggsfield ? "video" : isElevenLabs ? "audio" : "sparkles"}
                title="Choose a model"
                description={
                  isHiggsfield
                    ? "Pick one above or browse all Higgsfield models. Its prompt and settings appear here."
                    : isElevenLabs
                      ? "Speech, sound effects, music or the voice changer. Its settings appear here."
                      : "Its prompt and settings appear here."
                }
              />
            ) : schemaLoading ? (
              <div
                className="flex flex-1 flex-col gap-3"
                aria-busy="true"
                aria-label="Loading model settings"
              >
                <div className="min-h-32 flex-1 animate-pulse rounded-lg bg-raised" />
                <div className="h-10 w-2/3 animate-pulse rounded-lg bg-raised" />
              </div>
            ) : (
              // Remount per model so uncontrolled text areas
              // reset with the new defaults
              <div key={`${model}:${clears}`} className="flex min-h-0 flex-1 flex-col gap-3">
                {hasPrompt && (
                  <Field
                    label="Prompt"
                    required
                    info="Type @ to add one of your elements, or / to name an uploaded file (image 1, video 2…)"
                    className="relative flex min-h-28 flex-1 flex-col"
                  >
                    {(control) => (
                      <PromptInput
                        {...control}
                        rows={7}
                        value={String(inputs.prompt ?? "")}
                        onChange={(next) => updateInput("prompt", next)}
                        placeholder="Describe what you want to create. Type @ to use a saved element…"
                        className={cx(
                          textareaClass,
                          "min-h-0 flex-1 resize-none",
                        )}
                      />
                    )}
                  </Field>
                )}

                {mediaFields.length > 0 && (
                  <div
                    className={cx(
                      "grid shrink-0 gap-3",
                      mediaFields.length > 1 && "grid-cols-2",
                    )}
                  >
                    {mediaFields.map(([key, field]) => (
                      <SchemaField key={key} fieldKey={key} field={field} />
                    ))}
                  </div>
                )}

                {referenceVideos.length > 0 && (
                  <div className="ui-rise flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-sunken px-3 py-2.5">
                    <p className="flex min-w-0 flex-1 items-start gap-2 text-xs leading-5 text-fg-muted">
                      <Icon name="info" size={14} className="mt-0.5 shrink-0" />
                      <span>
                        <span className="font-medium text-fg">Changing this video</span>{" "}
                        (e.g. swapping a person)? Reference to video makes a new
                        one, so Seedance refuses edits here. Video edit keeps
                        your video&apos;s shape and length.
                      </span>
                    </p>
                    <Button size="sm" icon="video" onClick={switchToVideoEdit}>
                      Switch to Video edit
                    </Button>
                  </div>
                )}

                {/* Every short setting in one grid: 3 across when
                    the panel is wide enough, else 2 */}
                {(hasAspectRatio || hasResolution || mainFields.length > 0) && (
                  <div className="grid shrink-0 grid-cols-2 gap-3 @md:grid-cols-3">
                    {hasAspectRatio && (
                      <Field
                        label="Aspect ratio"
                        info={
                          cropsImages
                            ? "The video takes the start image's shape. Pick a ratio to crop the image (from the middle) to it before the run; your original stays as it is."
                            : cropsVideo
                              ? "The result keeps the input video's shape. Pick a ratio to crop the video (from the middle) to it before the run; this plays it through once, so it takes about as long as the clip. Your original stays as it is."
                              : undefined
                        }
                      >
                        {(control) => (
                          <select
                            {...control}
                            value={aspectRatio}
                            onChange={(event) =>
                              updateInput("aspect_ratio", event.target.value)
                            }
                            className={inputClass}
                          >
                            {aspectRatioOptions.map((ratio) => (
                              <option key={ratio} value={ratio}>
                                {ratio === "match_input_image"
                                  ? "Match input image"
                                  : ratio === "match_input_video"
                                    ? "Match input video"
                                    : ratio}
                              </option>
                            ))}
                          </select>
                        )}
                      </Field>
                    )}

                    {draftAvailable && (
                      <Field
                        label="Draft"
                        info="A quick, low-cost test run at 480p on the same model. Turn it off for full quality once you like the result."
                      >
                        {(control) => (
                          <label
                            className={cx(
                              "flex h-10 cursor-pointer items-center gap-2.5 rounded-lg border px-3 text-sm transition-colors",
                              draft
                                ? "border-accent bg-accent-soft text-fg"
                                : "border-line bg-sunken text-fg-muted hover:border-line-strong",
                            )}
                          >
                            <input
                              {...control}
                              type="checkbox"
                              checked={draft}
                              onChange={(event) => setDraft(event.target.checked)}
                              className="h-4 w-4 accent-[var(--accent)]"
                            />
                            {draft ? "On · 480p" : "Off"}
                          </label>
                        )}
                      </Field>
                    )}

                    {hasResolution && (
                      <Field label="Resolution">
                        {(control) => (
                          <select
                            {...control}
                            value={String(
                              inputs.resolution ?? resolutionOptions[0],
                            )}
                            onChange={(event) =>
                              updateInput("resolution", event.target.value)
                            }
                            className={inputClass}
                          >
                            {resolutionOptions.map((value) => (
                              <option key={value} value={value}>
                                {value}
                              </option>
                            ))}
                          </select>
                        )}
                      </Field>
                    )}
                    {mainFields.map(([key, field]) => (
                      <div
                        key={key}
                        className={cx(
                          // Long text spans the whole row
                          /description|negative/i.test(key) && "col-span-full",
                        )}
                      >
                        <SchemaField fieldKey={key} field={field} />
                      </div>
                    ))}
                  </div>
                )}

                {advancedFields.length > 0 && (
                  <details
                    className="group shrink-0 rounded-lg border border-line"
                    // Once open (after the height animation), make
                    // sure the new options are in view
                    onToggle={(event) => {
                      const details = event.currentTarget;
                      if (!details.open) return;
                      setTimeout(
                        () =>
                          details.scrollIntoView({
                            block: "nearest",
                            behavior: "smooth",
                          }),
                        260,
                      );
                    }}
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-sm font-medium text-fg-muted hover:text-fg">
                      <span>
                        Advanced settings
                        <span className="ml-1.5 text-fg-subtle">
                          ({advancedFields.length})
                        </span>
                      </span>
                      <Icon
                        name="chevronDown"
                        size={16}
                        className="transition-transform duration-200 group-open:rotate-180"
                      />
                    </summary>
                    <div className="space-y-4 border-t border-line p-3.5">
                      {advancedFields.map(([key, field]) => (
                        <SchemaField key={key} fieldKey={key} field={field} />
                      ))}
                    </div>
                  </details>
                )}

                {/* Music and sound effects: past results to
                    listen to and reuse */}
                {isElevenLabs && (model.startsWith("music/") || model.startsWith("sound/")) && (
                  <PastAudio tool={model.startsWith("music/") ? "music" : "sound"} />
                )}

                {!hasPrompt &&
                  !hasAspectRatio &&
                  !hasResolution &&
                  orderedFields.length === 0 && (
                    <p className="text-sm text-fg-subtle">
                      This model has no settings.
                    </p>
                  )}
              </div>
            )}
          </div>

          {/* Run: always visible at the bottom of the panel */}
          <div className="border-t border-line p-4">
            {error && (
              <div className="mb-3">
                <Alert>{error}</Alert>
              </div>
            )}

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0" aria-live="polite">
                <p className="text-[11px] font-medium uppercase tracking-[0.2em] text-fg-subtle">
                  {exactQuote ? "Cost" : "Estimated cost"}
                </p>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                  {!model ? (
                    <span className="text-sm text-fg-muted">—</span>
                  ) : !priced ? (
                    <span
                      className="text-base font-semibold text-warning"
                      title={
                        isHiggsfield
                          ? "Higgsfield bills this model by internal AI usage it doesn't report, so its runs are recorded as unpriced in Expenses."
                          : undefined
                      }
                    >
                      Unpriced
                    </span>
                  ) : schemaLoading || quoting ? (
                    <span className="inline-block h-7 w-24 animate-pulse rounded-md bg-raised" />
                  ) : estimate !== null ? (
                    <>
                      <span className="font-mono text-2xl font-semibold tracking-tight text-fg">
                        {exactQuote ? "" : "≈ "}
                        {formatCost(estimate)}
                      </span>
                      <span
                        className="text-xs text-fg-subtle"
                        title={
                          priceKind === "metered"
                            ? "Higgsfield bills this model by the video's actual size and length (and any input videos). The exact cost is measured when the run finishes."
                            : undefined
                        }
                      >
                        per run{estimateDetail ? ` · ${estimateDetail}` : ""}
                        {exactQuote ? ` · ${providerName}'s price` : ""}
                        {isElevenLabs && !exactQuote ? " · exact after the run" : ""}
                        {priceKind === "metered" ? " · exact after the run" : ""}
                      </span>
                    </>
                  ) : isElevenLabs ? (
                    <>
                      <span className="font-mono text-base font-semibold text-fg">
                        {elevenLabsPriceHint(model) ?? "—"}
                      </span>
                      <span className="text-xs text-fg-subtle">by the audio made · exact after the run</span>
                    </>
                  ) : isHiggsfield ? (
                    <>
                      <span className="font-mono text-base font-semibold text-fg">
                        {higgsfieldPriceHint(model) ?? "—"}
                      </span>
                      <span className="text-xs text-fg-subtle">
                        {priceKind === "metered"
                          ? "exact after the run"
                          : "no quote yet · recorded after the run"}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-mono text-base font-semibold text-fg">
                        {catalogModel?.priceHint ?? "—"}
                      </span>
                      <span className="text-xs text-fg-subtle">
                        depends on output size
                      </span>
                    </>
                  )}
                </div>
                {missing.length > 0 && !generating && (
                  <p className="mt-0.5 text-xs text-fg-subtle">
                    To continue, {missing.join(" and ")}.
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {/* What's entered is kept across a refresh;
                    this is the one way to erase it */}
                {dirty && !generating && (
                  <Button
                    variant="ghost"
                    size="lg"
                    icon="undo"
                    onClick={() => {
                      clearForm();
                      setClears((count) => count + 1);
                    }}
                    title="Back to the model's defaults"
                  >
                    Clear
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="lg"
                  icon={generating ? undefined : "sparkles"}
                  onClick={generate}
                  disabled={!canGenerate}
                  className="shrink-0 sm:w-44"
                >
                  {generating ? (
                    <>
                      <Spinner /> {preparing || "Starting…"}
                    </>
                  ) : draft ? (
                    "Generate draft"
                  ) : (
                    "Generate"
                  )}
                </Button>
              </div>
            </div>
          </div>
        </section>

        {/* ================= OUTPUT ================= */}
        <section
          ref={outputRef}
          aria-label="Output"
          className={cx(
            panelClass,
            "min-h-[24rem] scroll-mt-20 overflow-hidden",
          )}
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">Output</h2>
              {status && (
                <Badge
                  tone={
                    status === "succeeded"
                      ? "success"
                      : status === "failed" || status === "canceled"
                        ? "danger"
                        : status === "unknown"
                          ? "warning"
                          : "accent"
                  }
                >
                  {status}
                </Badge>
              )}
              {runId && (
                <button
                  type="button"
                  onClick={copyRunLink}
                  title="A link that opens this run with the same settings, to reuse later or share"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-fg-subtle transition-colors hover:bg-raised hover:text-fg"
                >
                  <Icon name={linkCopied ? "check" : "link"} size={14} />
                  {linkCopied ? "Copied" : "Copy link"}
                </button>
              )}
            </div>

            {status === "succeeded" && outputUrls.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1.5">
                {outputUrls.map((url, index) => (
                  <Button
                    key={`download-${index}`}
                    variant="secondary"
                    size="sm"
                    icon="download"
                    onClick={() => download(url, outputFilename(index))}
                  >
                    Download{outputUrls.length > 1 ? ` ${index + 1}` : ""}
                  </Button>
                ))}
                {/* The saved copy is the first output */}
                <SaveToLibraryButton key={result!.prediction.id} generationId={result!.prediction.id} size="sm" />
                {(readyType === "image" || readyType === "video" || readyType === "audio") && (
                  <Button variant="secondary" size="sm" icon="at" onClick={() => setAddingToElement(true)}>
                    Add to element
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* The result fills whatever space the panel has */}
          <div
            className="relative flex min-h-0 flex-1 items-center justify-center bg-sunken/60 p-4"
            aria-live="polite"
          >
            {isRunning || landing ? (
              <div className="flex flex-col items-center text-center">
                <NaarLoader phase={landing ? "land" : "orbit"} />
                <p className="mt-2 text-sm font-medium text-fg">
                  {landing ? readyTitle : makingTitle}
                </p>
                {!landing && (
                  <p className="mt-1 max-w-xs text-xs text-fg-subtle">
                    {makingNote}
                  </p>
                )}
                {/* Once it has started on the platform: stop it
                    (and its cost). Higgsfield only cancels a run
                    still queued ("starting"); after that, say so */}
                {!landing && !generating && !preparing && result && isHiggsfield && status !== "starting" ? (
                  <p className="mt-4 max-w-xs text-xs text-fg-subtle">
                    Higgsfield has started this run, so it can&apos;t be canceled now. It will finish and appear in
                    History.
                  </p>
                ) : !landing && !generating && !preparing && result && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="close"
                    className="mt-4"
                    disabled={canceling}
                    onClick={cancel}
                  >
                    {canceling ? "Canceling…" : "Cancel run"}
                  </Button>
                )}
              </div>
            ) : status === "succeeded" && outputUrls.length > 0 ? (
              <div
                className={cx(
                  "grid h-full w-full gap-3",
                  outputUrls.length > 1 && "grid-cols-2 auto-rows-fr",
                )}
              >
                {outputUrls.map((url, index) => {
                  const outputType = getOutputType(url, outputHint);

                  return (
                    <div
                      key={`${url}-${index}`}
                      ref={(element) => {
                        outputTiles.current[index] = element;
                      }}
                      className="group relative flex min-h-0 items-center justify-center overflow-hidden rounded-lg"
                    >
                      {outputType === "audio" ? (
                        <audio src={url} controls className="w-full" />
                      ) : (
                        <OutputMedia
                          src={url}
                          kind={outputType === "video" ? "video" : "image"}
                          alt={`Generated output ${index + 1}`}
                          viewLabel={`View output ${outputUrls.length > 1 ? `${index + 1} ` : ""}full size`}
                          onView={() => openOutput(index)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : status === "unknown" ? (
              // Polling gave up; the server still finishes the
              // run and records it in History
              <Alert tone="warning">
                <p className="font-medium">Still waiting on {providerName}</p>
                <p className="mt-0.5 text-xs opacity-90">
                  We stopped checking here, but the run is tracked: its result
                  and cost will appear in History.
                </p>
              </Alert>
            ) : status === "failed" || status === "canceled" ? (
              <Alert>
                <p className="font-medium">Generation {status}</p>
                <p className="mt-0.5 text-xs opacity-90">
                  {status === "canceled"
                    ? "This run was stopped, so there's no result. Canceled runs aren't added to Expenses."
                    : result?.prediction.error ||
                      "The model couldn't complete this run. Failed runs aren't added to Expenses."}
                </p>
                {editRefused && referenceVideos.length > 0 && (
                  <div className="mt-3">
                    <Button size="sm" icon="video" onClick={switchToVideoEdit}>
                      Switch to Video edit, keeping your files
                    </Button>
                  </div>
                )}
              </Alert>
            ) : (
              <EmptyState
                compact
                icon="image"
                title="Nothing generated yet"
                description="Your result will appear here. It's also saved to History."
              />
            )}
          </div>

          {status === "succeeded" &&
            outputUrls.length > 0 &&
            isUpscalableDraft({ provider, inputs: result?.inputs, outputType: readyType }) && (
              <UpscaleDraft
                key={result!.prediction.id}
                model={model}
                project={project}
                inputs={result!.inputs ?? {}}
                className="mx-4 mb-3"
              />
            )}

          {status === "succeeded" && outputUrls.length > 0 && (
            <dl className="flex flex-wrap gap-x-6 gap-y-1 border-t border-line px-4 py-2.5 text-xs">
              <div className="flex gap-1.5">
                <dt className="text-fg-subtle">Cost</dt>
                <dd className="font-mono font-medium text-fg">
                  {formatCost(result?.costUsd)}
                </dd>
              </div>
              <div className="flex gap-1.5">
                <dt className="text-fg-subtle">Run time</dt>
                <dd className="font-medium text-fg">
                  {typeof predictTime === "number"
                    ? `${predictTime.toFixed(1)}s`
                    : "—"}
                </dd>
              </div>
              <div className="flex gap-1.5">
                <dt className="text-fg-subtle">Output</dt>
                <dd className="font-medium tabular-nums text-fg">
                  <MediaDetails src={outputUrls[0]} kind={getOutputType(outputUrls[0], outputHint)} />
                </dd>
              </div>
              <div className="text-fg-subtle">Saved to History</div>
            </dl>
          )}
        </section>
      </div>

      {browsing &&
        (isHiggsfield ? (
          <HiggsfieldModelBrowser
            models={listedModels}
            current={model}
            onPick={chooseModel}
            onClose={() => setBrowsing(false)}
          />
        ) : (
          <ModelBrowserDialog onClose={() => setBrowsing(false)} />
        ))}

      {viewing && (
        <MediaPreviewDialog
          preview={viewing.preview}
          gallery={viewable}
          startIndex={viewing.index}
          onClose={() => setViewing(null)}
          onDownload={(item, index) => download(item.src, outputFilename(viewable[index].at))}
        />
      )}

      {addingToElement && result && outputUrls[0] && (readyType === "image" || readyType === "video" || readyType === "audio") && (
        <AddToElementDialog
          generationId={result.prediction.id}
          kind={readyType}
          preview={outputUrls[0]}
          onClose={() => setAddingToElement(false)}
        />
      )}
    </>
  );
}
