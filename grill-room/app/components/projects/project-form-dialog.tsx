import {
  actionErrorMessage,
  callAction,
  useActionMutation,
  useActionQuery,
} from "@agent-native/core/client/hooks";
import { useT } from "@agent-native/core/client/i18n";
import {
  DEFAULT_DURABLE_EXPORT_FOLDER,
  DEFAULT_PROJECT_SLUG_PATTERN,
  PROJECT_TRACKER_KINDS,
  PROJECT_VISIBILITIES,
  type DeliveryRecipe,
  type ProjectTrackerKind,
  type ProjectVisibility,
} from "@shared/session-constants";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { actionErrorCode } from "@/lib/decisions";
import {
  PROJECT_ERROR,
  TRACKER_KIND_LABEL_KEY,
  VISIBILITY_LABEL_KEY,
  type Project,
  type ProjectField,
} from "@/lib/projects";

import {
  ProjectDeliverySettings,
  seedDeliverySettings,
  withDeliverySettings,
} from "./project-delivery-settings";

interface ProjectFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The project being edited, or null to register a new one. */
  project: Project | null;
}

type FieldErrors = Partial<Record<ProjectField, string>>;

/** Changing any folder can resolve what was refused under these, such as the two overlapping. */
const EXPORT_FOLDER_FIELDS: ProjectField[] = [
  "workingExportFolder",
  "durableExportFolder",
];

function withoutFields(
  errors: FieldErrors,
  fields: ProjectField[],
): FieldErrors {
  const next = { ...errors };
  for (const field of fields) delete next[field];
  return next;
}

/**
 * The measured visibility of a saved export folder, under that folder's hint.
 * `measured` and `savedFolder` come from the `get-project` query, so both are
 * undefined while registering or loading and nothing renders. The
 * measurement describes the saved folder, so a field edited away from it
 * shows nothing.
 */
export function FolderVisibilityLine({
  kind,
  measured,
  savedFolder,
  field,
}: {
  kind: "durable" | "working";
  measured: ProjectVisibility | null | undefined;
  savedFolder: string | undefined;
  field: string;
}) {
  const t = useT();
  if (measured !== "ignored" || savedFolder === undefined) return null;
  if (field.trim() !== savedFolder) return null;
  return kind === "durable" ? (
    <p
      data-testid="project-durable-ignored-warning"
      className="text-xs text-owed"
    >
      {t("projects.durableFolderIgnoredWarning")}
    </p>
  ) : (
    <p data-testid="project-working-ignored-note" className="text-xs text-owed">
      {t("projects.workingFolderIgnoredNote")}
    </p>
  );
}

export function ProjectFormDialog({
  open,
  onOpenChange,
  project,
}: ProjectFormDialogProps) {
  const t = useT();
  const [root, setRoot] = useState("");
  const [resolvedRoot, setResolvedRoot] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [namePlaceholder, setNamePlaceholder] = useState("");
  const [verifyCommand, setVerifyCommand] = useState("");
  const [verifySuggested, setVerifySuggested] = useState(false);
  const [workingExportFolder, setWorkingExportFolder] = useState("");
  const [durableExportFolder, setDurableExportFolder] = useState("");
  const [slugPattern, setSlugPattern] = useState(DEFAULT_PROJECT_SLUG_PATTERN);
  const [trackerKind, setTrackerKind] =
    useState<ProjectTrackerKind>("markdown");
  const [buildRecordLogging, setBuildRecordLogging] = useState(false);
  const [visibility, setVisibility] = useState<ProjectVisibility>("tracked");
  const projectDetail = useActionQuery(
    "get-project",
    { id: project?.id ?? "" },
    { enabled: open && project !== null },
  );
  const [deliveryRecipe, setDeliveryRecipe] =
    useState<DeliveryRecipe>("pull-request");
  const [adversarialReview, setAdversarialReview] = useState(true);
  const [preflightStep, setPreflightStep] = useState(true);
  const [maxTicketsInFlight, setMaxTicketsInFlight] = useState("");
  const [visibilitySeeded, setVisibilitySeeded] = useState(false);
  const [workingExportFolderSuggested, setWorkingExportFolderSuggested] =
    useState(false);
  const [slugPatternSuggested, setSlugPatternSuggested] = useState(false);
  const [trackerDiagnostic, setTrackerDiagnostic] = useState<string | null>(
    null,
  );
  const [detecting, setDetecting] = useState(false);
  // Apart, so that a lookup clears only what an earlier lookup refused. On a
  // field with both, the error of the save shows.
  const [lookupErrors, setLookupErrors] = useState<FieldErrors>({});
  const [saveErrors, setSaveErrors] = useState<FieldErrors>({});
  const errors: FieldErrors = { ...lookupErrors, ...saveErrors };

  const [previous, setPrevious] = useState({ open: false, project });
  if (previous.open !== open || previous.project !== project) {
    setPrevious({ open, project });
    setDetecting(false);
    if (open) {
      setRoot(project?.rootPath ?? "");
      setResolvedRoot(project?.rootPath ?? null);
      setName(project?.name ?? "");
      setNamePlaceholder(project?.name ?? "");
      setVerifyCommand(project?.verifyCommand ?? "");
      setVerifySuggested(false);
      setWorkingExportFolder(project?.workingExportFolder ?? "");
      setWorkingExportFolderSuggested(false);
      setDurableExportFolder(project?.durableExportFolder ?? "");
      setSlugPattern(project?.slugPattern ?? DEFAULT_PROJECT_SLUG_PATTERN);
      setSlugPatternSuggested(false);
      setTrackerKind(
        (project?.trackerKind as ProjectTrackerKind) ?? "markdown",
      );
      setBuildRecordLogging(project?.buildRecordLogging ?? false);
      setVisibility((project?.visibility as ProjectVisibility) ?? "tracked");
      setVisibilitySeeded(false);
      const seeded = seedDeliverySettings(project);
      setDeliveryRecipe(seeded.deliveryRecipe);
      setAdversarialReview(seeded.adversarialReview);
      setPreflightStep(seeded.preflightStep);
      setMaxTicketsInFlight(String(seeded.maxTicketsInFlight));
      setTrackerDiagnostic(project?.trackerDiagnostic ?? null);
      setLookupErrors({});
      setSaveErrors({});
    }
  }

  // Whether the operator has set these by hand; a detection never overwrites that.
  const verifyTouched = useRef(false);
  const visibilityTouched = useRef(false);
  const workingExportFolderTouched = useRef(false);
  const slugPatternTouched = useRef(false);
  const detection = useRef(0);

  // Refs cannot be written while rendering, so they follow in the same commit,
  // before a detection that ends in between can read the old ones. A detection
  // belongs to the form that asked, so none that is still running counts after.
  useLayoutEffect(() => {
    detection.current += 1;
    if (!open) return;
    verifyTouched.current = project !== null;
    visibilityTouched.current = project !== null;
    workingExportFolderTouched.current = project !== null;
    slugPatternTouched.current = project !== null;
  }, [open, project]);

  /** Ask the registry what it would detect, and pre-fill whatever the operator has not set. */
  async function detect(folder: string, exportTo: string) {
    if (folder.trim().length === 0) return;
    const run = ++detection.current;
    setDetecting(true);
    try {
      const found = await callAction(
        "suggest-project-defaults",
        {
          folder: folder.trim(),
          ...(exportTo.trim().length > 0
            ? { workingExportFolder: exportTo.trim() }
            : {}),
        },
        { method: "GET" },
      );
      if (run !== detection.current) return;
      setResolvedRoot(found.root);
      setNamePlaceholder(found.name);
      setLookupErrors({});
      if (!verifyTouched.current && found.verifyCommand) {
        setVerifyCommand(found.verifyCommand);
        setVerifySuggested(true);
      }
      if (!visibilityTouched.current && found.visibility) {
        setVisibility(found.visibility);
        setVisibilitySeeded(true);
      }
      if (!workingExportFolderTouched.current && found.trackerExportFolder) {
        setWorkingExportFolder(found.trackerExportFolder);
        setWorkingExportFolderSuggested(true);
      }
      if (!slugPatternTouched.current && found.trackerSlugPattern) {
        setSlugPattern(found.trackerSlugPattern);
        setSlugPatternSuggested(true);
      }
    } catch (error) {
      if (run !== detection.current) return;
      setResolvedRoot(null);
      const refused = fieldErrorsOf(error);
      setLookupErrors((current) => ({ ...current, ...refused }));
    } finally {
      if (run === detection.current) setDetecting(false);
    }
  }

  /** The sentence beside each field a refusal concerns, or null when no field is at fault. */
  function fieldErrorsOf(error: unknown): FieldErrors | null {
    const mapped = PROJECT_ERROR[actionErrorCode(error) ?? ""];
    if (!mapped) return null;
    const message = t(mapped.key);
    return Object.fromEntries(mapped.fields.map((field) => [field, message]));
  }

  /** Clears what a save or a lookup refused under these fields. */
  function clearErrors(fields: ProjectField[]) {
    setLookupErrors((current) => withoutFields(current, fields));
    setSaveErrors((current) => withoutFields(current, fields));
  }

  function onSaveError(error: unknown) {
    const refused = fieldErrorsOf(error);
    if (refused) {
      setSaveErrors((current) => ({ ...current, ...refused }));
      return;
    }
    toast.error(actionErrorMessage(error) ?? t("projects.saveFailed"));
  }

  const register = useActionMutation("register-project", {
    onSuccess: () => onOpenChange(false),
    onError: onSaveError,
  });
  const update = useActionMutation("update-project", {
    onSuccess: () => onOpenChange(false),
    onError: onSaveError,
  });
  const saving = register.isPending || update.isPending;

  const refreshTracker = useActionMutation("refresh-project-tracker", {
    onSuccess: (updated) => {
      setWorkingExportFolder(updated.workingExportFolder);
      setSlugPattern(updated.slugPattern);
      setTrackerDiagnostic(updated.trackerDiagnostic ?? null);
      toast.success(t("projects.trackerRefreshed"));
    },
    onError: (error) => {
      toast.error(
        actionErrorMessage(error) ?? t("projects.trackerRefreshFailed"),
      );
    },
  });

  const canSubmit =
    root.trim().length > 0 &&
    verifyCommand.trim().length > 0 &&
    workingExportFolder.trim().length > 0;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || saving) return;
    setLookupErrors({});
    setSaveErrors({});
    const fields = {
      root: root.trim(),
      verifyCommand: verifyCommand.trim(),
      workingExportFolder: workingExportFolder.trim(),
      durableExportFolder: durableExportFolder.trim(),
      name: name.trim(),
      slugPattern: slugPattern.trim(),
      trackerKind,
      buildRecordLogging,
      visibility,
    };
    if (project) {
      update.mutate({
        id: project.id,
        ...withDeliverySettings(fields, {
          deliveryRecipe,
          adversarialReview,
          preflightStep,
          // A blank field is left out, so the stored value is kept.
          maxTicketsInFlight:
            maxTicketsInFlight.trim().length > 0
              ? Number(maxTicketsInFlight)
              : undefined,
        }),
      });
    } else {
      register.mutate(fields);
    }
  }

  function hint(field: ProjectField, fallback: string | null, id: string) {
    const error = errors[field];
    if (!error && !fallback) return null;
    return (
      <p
        id={id}
        className={
          error ? "text-xs text-destructive" : "text-xs text-muted-foreground"
        }
      >
        {error ?? fallback}
      </p>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t(project ? "projects.editTitle" : "projects.addTitle")}
          </DialogTitle>
          <DialogDescription>{t("projects.description")}</DialogDescription>
        </DialogHeader>
        {/* The registry validates every field; the browser's own number-range
            check would stop a save before its refusal can show beside the field. */}
        <form
          noValidate
          onSubmit={handleSubmit}
          className="space-y-4"
          data-testid="project-form"
        >
          <div className="space-y-2">
            <Label htmlFor="project-root">{t("projects.rootLabel")}</Label>
            <Input
              id="project-root"
              value={root}
              onChange={(event) => {
                setRoot(event.target.value);
                setResolvedRoot(null);
                clearErrors(["root", ...EXPORT_FOLDER_FIELDS]);
              }}
              onBlur={() => void detect(root, workingExportFolder)}
              placeholder={t("projects.rootPlaceholder")}
              aria-invalid={errors.root !== undefined}
              aria-describedby="project-root-hint"
              spellCheck={false}
              autoFocus={!project}
            />
            {hint(
              "root",
              detecting
                ? t("projects.detecting")
                : resolvedRoot
                  ? t("projects.rootResolved", { root: resolvedRoot })
                  : t("projects.rootHint"),
              "project-root-hint",
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="project-name">{t("projects.nameLabel")}</Label>
              <Input
                id="project-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={namePlaceholder}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="project-verify">
                {t("projects.verifyCommandLabel")}
              </Label>
              <Input
                id="project-verify"
                value={verifyCommand}
                onChange={(event) => {
                  verifyTouched.current = true;
                  setVerifySuggested(false);
                  setVerifyCommand(event.target.value);
                  clearErrors(["verifyCommand"]);
                }}
                placeholder={t("projects.verifyCommandPlaceholder")}
                aria-invalid={errors.verifyCommand !== undefined}
                aria-describedby="project-verify-hint"
                className="font-mono"
                spellCheck={false}
              />
              {hint(
                "verifyCommand",
                verifySuggested ? t("projects.verifyCommandSuggested") : null,
                "project-verify-hint",
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="project-durable">
                {t("projects.durableExportFolderLabel")}
              </Label>
              <Input
                id="project-durable"
                value={durableExportFolder}
                onChange={(event) => {
                  setDurableExportFolder(event.target.value);
                  clearErrors(EXPORT_FOLDER_FIELDS);
                }}
                placeholder={DEFAULT_DURABLE_EXPORT_FOLDER}
                aria-invalid={errors.durableExportFolder !== undefined}
                aria-describedby="project-durable-hint"
                className="font-mono"
                spellCheck={false}
              />
              {hint(
                "durableExportFolder",
                t("projects.durableExportFolderHint"),
                "project-durable-hint",
              )}
              <FolderVisibilityLine
                kind="durable"
                measured={projectDetail.data?.folderVisibility?.durable}
                savedFolder={projectDetail.data?.durableExportFolder}
                field={durableExportFolder}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="project-export">
                {t("projects.workingExportFolderLabel")}
              </Label>
              <Input
                id="project-export"
                value={workingExportFolder}
                onChange={(event) => {
                  workingExportFolderTouched.current = true;
                  setWorkingExportFolderSuggested(false);
                  setWorkingExportFolder(event.target.value);
                  clearErrors(EXPORT_FOLDER_FIELDS);
                }}
                onBlur={() => void detect(root, workingExportFolder)}
                placeholder={t("projects.workingExportFolderPlaceholder")}
                aria-invalid={errors.workingExportFolder !== undefined}
                aria-describedby="project-export-hint"
                className="font-mono"
                spellCheck={false}
              />
              {hint(
                "workingExportFolder",
                workingExportFolderSuggested
                  ? t("projects.workingExportFolderSuggested")
                  : t("projects.workingExportFolderHint"),
                "project-export-hint",
              )}
              <FolderVisibilityLine
                kind="working"
                measured={projectDetail.data?.folderVisibility?.working}
                savedFolder={projectDetail.data?.workingExportFolder}
                field={workingExportFolder}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="project-slug">
                {t("projects.slugPatternLabel")}
              </Label>
              <Input
                id="project-slug"
                value={slugPattern}
                onChange={(event) => {
                  slugPatternTouched.current = true;
                  setSlugPatternSuggested(false);
                  setSlugPattern(event.target.value);
                  clearErrors(["slugPattern"]);
                }}
                placeholder={DEFAULT_PROJECT_SLUG_PATTERN}
                aria-invalid={errors.slugPattern !== undefined}
                aria-describedby="project-slug-hint"
                className="font-mono"
                spellCheck={false}
              />
              {hint(
                "slugPattern",
                slugPatternSuggested
                  ? t("projects.slugPatternSuggested")
                  : t("projects.slugPatternHint"),
                "project-slug-hint",
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="project-tracker">
                {t("projects.trackerKindLabel")}
              </Label>
              <Select
                value={trackerKind}
                onValueChange={(value) =>
                  setTrackerKind(value as ProjectTrackerKind)
                }
              >
                <SelectTrigger id="project-tracker">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_TRACKER_KINDS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(TRACKER_KIND_LABEL_KEY[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="project-visibility">
                {t("projects.visibilityLabel")}
              </Label>
              <Select
                value={visibility}
                onValueChange={(value) => {
                  visibilityTouched.current = true;
                  setVisibilitySeeded(false);
                  setVisibility(value as ProjectVisibility);
                }}
              >
                <SelectTrigger
                  id="project-visibility"
                  aria-describedby="project-visibility-hint"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_VISIBILITIES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(VISIBILITY_LABEL_KEY[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {visibilitySeeded ? (
                <p
                  id="project-visibility-hint"
                  className="text-xs text-muted-foreground"
                >
                  {t("projects.visibilitySeeded")}
                </p>
              ) : null}
            </div>
          </div>

          {project ? (
            <div className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-3">
              <div className="space-y-0.5">
                <Label>{t("projects.trackerRefreshLabel")}</Label>
                <p
                  className={
                    trackerDiagnostic
                      ? "text-xs text-destructive"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {trackerDiagnostic ?? t("projects.trackerRefreshHint")}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => refreshTracker.mutate({ id: project.id })}
                disabled={refreshTracker.isPending}
              >
                {refreshTracker.isPending && <Spinner className="size-4" />}
                {t("projects.trackerRefresh")}
              </Button>
            </div>
          ) : null}

          {project ? (
            <ProjectDeliverySettings
              deliveryRecipe={deliveryRecipe}
              onDeliveryRecipeChange={setDeliveryRecipe}
              adversarialReview={adversarialReview}
              onAdversarialReviewChange={setAdversarialReview}
              preflightStep={preflightStep}
              onPreflightStepChange={setPreflightStep}
              maxTicketsInFlight={maxTicketsInFlight}
              onMaxTicketsInFlightChange={(value) => {
                setMaxTicketsInFlight(value);
                clearErrors(["maxTicketsInFlight"]);
              }}
              maxTicketsInFlightError={errors.maxTicketsInFlight}
              hasRemote={projectDetail.data?.hasRemote}
            />
          ) : null}

          <div className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-3">
            <div className="space-y-0.5">
              <Label htmlFor="project-build-records">
                {t("projects.buildRecordLoggingLabel")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t("projects.buildRecordLoggingHint")}
              </p>
            </div>
            <Switch
              id="project-build-records"
              checked={buildRecordLogging}
              onCheckedChange={setBuildRecordLogging}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              {t("projects.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!canSubmit || saving}
              data-testid="project-save"
            >
              {saving && <Spinner className="size-4" />}
              {t(saving ? "projects.saving" : "projects.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
