/**
 * This computer's Host, in the desktop application (Figma O74–O81, 4747:25255…25927): found and
 * connected by the application itself, with no address, code or approval. A page of Settings'
 * Hosts: it says how far that went and what the user can do where it stopped (check again, start
 * the management service, use the Host running now); it needs no Host saved to show a first
 * connection that failed. Its Connection details once it is saved; "Other Hosts" opens the saved
 * Hosts (Add Host there pairs others); "Manage this Host" hands over to the Host saved.
 */
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FactCard, PageHeading, type FactModel } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import { SettingRow } from "../../../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { useText, type Messages } from "../../../../../i18n";
import type { LocalIdentity } from "../../../../../services/hosts/host-registry";
import type { LocalHostStep } from "../../../../../services/hosts/local-host";
import { colors, radius, space, type } from "../../../../../theme";
import { AppSettingsShell } from "../../../shells";

/** This computer's Host, in the desktop application. `name`: its saved name (null until it is
 * saved); `entryId`: its saved record, once it is. */
export interface ThisComputer {
  readonly step: Exclude<LocalHostStep, { step: "unsupported" }>;
  readonly name: string | null;
  readonly entryId: string | null;
  readonly onStart: () => void;
  readonly onRetry: () => void;
  /** Use the Host reviewed: its identity, as the review showed it. */
  readonly onUseRunning: (reviewed: LocalIdentity) => void;
  /** After an update whose result is not known: read again which Host is saved. */
  readonly onCheckReplacement: () => void;
  readonly onContinue: () => void;
}

interface ComputerPage {
  readonly title: string;
  readonly lead: string;
  readonly fact: FactModel;
  readonly note: string;
  readonly status?: string;
  readonly actions: readonly ButtonProps[];
}

/** As the design has them (Figma O74–O81). `reviewing`: the identity of another Host found here,
 * under review (O81) before it is used: only the one the page shows now. */
function computerPage(
  { step, name, entryId, onStart, onRetry, onUseRunning, onCheckReplacement, onContinue }: ThisComputer,
  c: Messages["add"]["computer"],
  navigate: ReturnType<typeof useNavigate>,
  reviewing: LocalIdentity | null,
  review: (reviewing: LocalIdentity | null) => void,
): ComputerPage {
  const host = name ?? c.thisComputer;
  // Settings' Hosts opened over this page (closing it returns here); this Host, once saved, is
  // where getting started hands over (`finish`: closing it returns where getting started would).
  const others: ButtonProps = { label: c.others, onPress: () => navigate.go(paths.hosts) };
  switch (step.step) {
    case "finding":
      return {
        title: c.finding.title,
        lead: c.finding.lead,
        fact: { caption: c.caption, title: c.finding.fact, tone: "waiting", lines: [c.finding.line] },
        note: c.finding.note,
        status: c.finding.status,
        actions: [{ label: c.continueChecking, onPress: onRetry }, others],
      };
    case "saved":
      return {
        title: c.saved.title(host),
        lead: c.saved.lead,
        fact: { caption: c.caption, title: c.saved.fact, tone: "healthy", lines: [c.saved.line] },
        note: c.saved.note,
        actions: [...(entryId === null ? [] : [{ label: c.saved.manage, onPress: () => navigate.finish("onboarding", paths.host(entryId)) }]), { label: c.saved.done, onPress: onContinue, primary: true }],
      };
    case "changed":
      // O80, then O81: never used before the user reviews it and chooses to; what is used is the
      // identity reviewed, never one found since (shown for review in its place).
      return reviewing !== null
        ? {
            title: c.review.title,
            lead: c.review.lead,
            fact: { caption: c.review.caption, title: c.review.fact, code: reviewing.fingerprint || undefined, lines: [c.hostId(reviewing.hostId), c.review.line] },
            note: c.review.note,
            actions: [{ label: c.review.back, onPress: () => review(null) }, { label: c.review.use, onPress: () => onUseRunning(reviewing), primary: true }],
          }
        : {
            title: c.changed.title,
            lead: c.changed.lead,
            fact: { caption: c.changed.caption, title: c.changed.fact, tone: "failed", lines: [c.changed.line] },
            note: c.changed.note,
            actions: [others, { label: c.changed.review, onPress: () => review(step.candidate), primary: true }],
          };
    case "replacing":
      return {
        title: c.review.title,
        lead: c.replacing.lead,
        fact: { caption: c.review.caption, title: c.review.fact, code: step.candidate.fingerprint || undefined, lines: [c.hostId(step.candidate.hostId)] },
        note: c.replacing.note,
        status: c.replacing.status,
        actions: [],
      };
    case "replace_unknown":
      return {
        title: c.unknown.title,
        lead: c.unknown.lead,
        fact: { caption: c.unknown.caption, title: c.unknown.fact, tone: "waiting", lines: [c.hostId(step.candidate.hostId)] },
        note: c.unknown.note,
        actions: [others, { label: c.unknown.check, onPress: onCheckReplacement, primary: true }],
      };
    case "unreadable":
      // O79: no Other Hosts here.
      return {
        title: c.unreadable.title,
        lead: c.unreadable.lead(name),
        fact: { caption: c.unreadable.caption, title: c.unreadable.fact, tone: "failed", lines: [step.problem] },
        note: c.unreadable.note,
        actions: [{ label: c.unreadable.retry, onPress: onRetry, primary: true }],
      };
    case "service":
      switch (step.service.state) {
        case "stopped":
          return {
            title: c.stopped.title,
            lead: c.stopped.lead(host),
            fact: { caption: c.caption, title: c.stopped.fact, tone: "inactive", lines: [c.stopped.line] },
            note: c.stopped.note,
            actions: [others, { label: c.stopped.start, onPress: onStart, primary: true }],
          };
        case "failed":
          // O77: no Other Hosts here.
          return {
            title: c.failed.title,
            lead: c.failed.lead(host),
            fact: { caption: c.failed.caption, title: c.failed.fact, tone: "failed", lines: [step.service.problem ?? c.failed.line] },
            note: c.failed.note,
            actions: [{ label: c.failed.retry, onPress: onStart, primary: true }],
          };
        case "other_version":
          // O78's Review updates waits for an Updates page: checking again until then.
          return {
            title: c.otherVersion.title,
            lead: c.otherVersion.lead(host),
            fact: { caption: c.otherVersion.caption, title: c.otherVersion.fact, tone: "failed", lines: [c.otherVersion.line] },
            note: c.otherVersion.note,
            actions: [others, { label: c.otherVersion.retry, onPress: onRetry, primary: true }],
          };
        case "starting":
        case "stopping": {
          const shown = step.service.state === "starting" ? c.starting : c.stopping;
          return {
            title: shown.title,
            lead: c.moment,
            fact: { caption: shown.caption, title: c.controller, tone: "waiting" },
            note: c.finding.note,
            status: c.working,
            actions: [others],
          };
        }
        case "running":
          return { title: c.finding.title, lead: c.finding.lead, fact: { caption: c.caption, title: c.finding.fact, tone: "waiting" }, note: c.finding.note, actions: [others] };
      }
  }
}

export function ThisComputerScreen(thisComputer: ThisComputer) {
  const navigate = useNavigate();
  const c = useText().add.computer;
  const [reviewing, review] = useState<LocalIdentity | null>(null);
  // A review holds only while the Host the page shows is the one reviewed.
  const { step, entryId } = thisComputer;
  const shown = reviewing !== null && step.step === "changed" && step.candidate.identityKey === reviewing.identityKey ? reviewing : null;
  const page = computerPage(thisComputer, c, navigate, shown, review);
  return (
    <AppSettingsShell page="hosts" inner={page.title} footer={{ status: page.status, actions: page.actions }}>
      <PageHeading title={page.title} lead={page.lead} />
      <FactCard fact={page.fact} />
      <Text style={styles.note}>{page.note}</Text>
      {entryId === null ? null : (
        <View style={styles.rows}>
          <SettingRow label={c.details} onPress={() => navigate.go(paths.hostConnection(entryId))} />
        </View>
      )}
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
  rows: { backgroundColor: colors.choice, borderRadius: radius.md, overflow: "hidden" },
  note: { ...type.body, color: colors.textSecondary, marginVertical: space.md },
});
