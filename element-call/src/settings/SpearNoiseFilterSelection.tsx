/*
Spear: "Noise filter" choice under the microphone in Settings → Audio
(see livekit/spearNoiseFilter.ts). Laid out like the device lists above it.

SPDX-License-Identifier: AGPL-3.0-only
*/

import { type ChangeEvent, type FC, useId } from "react";
import {
  Heading,
  HelpMessage,
  InlineField,
  Label,
  RadioControl,
  Separator,
} from "@vector-im/compound-web";

import {
  type NoiseFilterMode,
  noiseFilter,
  strongFilterSupported,
} from "../livekit/spearNoiseFilter";
import { useSetting } from "./settings";
import styles from "./DeviceSelection.module.css";

const OPTIONS: { mode: NoiseFilterMode; label: string; help: string }[] = [
  {
    mode: "strong",
    label: "Strong",
    help: "Also removes keyboards, fans and voices in the room. Runs on your device; uses a little more CPU.",
  },
  {
    mode: "browser",
    label: "Standard",
    help: "Your browser's built-in filter. Removes steady background hum.",
  },
  {
    mode: "off",
    label: "Off",
    help: "No filtering, for music or instruments.",
  },
];

export const SpearNoiseFilterSelection: FC = () => {
  const groupId = useId();
  const [mode, setMode] = useSetting(noiseFilter);
  const options = strongFilterSupported()
    ? OPTIONS
    : OPTIONS.filter((o) => o.mode !== "strong");

  return (
    <div className={styles.selection}>
      <Heading
        type="body"
        weight="semibold"
        size="sm"
        as="h4"
        className={styles.title}
      >
        Noise filter
      </Heading>
      <Separator className={styles.separator} />
      <div className={styles.options}>
        {options.map(({ mode: value, label, help }) => (
          <InlineField
            key={value}
            name={groupId}
            control={
              <RadioControl
                checked={mode === value}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setMode(e.target.value as NoiseFilterMode)
                }
                value={value}
              />
            }
          >
            <Label>{label}</Label>
            <HelpMessage>{help}</HelpMessage>
          </InlineField>
        ))}
      </div>
    </div>
  );
};
