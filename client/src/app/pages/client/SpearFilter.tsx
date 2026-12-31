// Spear: search field and filters shared by the Games and Soundboard pages and their menus in
// the call bar.
import React from 'react';
import { Box, Chip, color, config, Icon, IconButton, Icons, Input, Text, toRem } from 'folds';
import { getMxIdLocalPart } from '../../utils/matrix';

export function SearchField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}): JSX.Element {
  const { label, value, onChange } = props;

  return (
    <Input
      size="300"
      radii="300"
      variant="SurfaceVariant"
      placeholder={label}
      aria-label={label}
      before={<Icon size="100" src={Icons.Search} />}
      after={
        value ? (
          <IconButton
            size="300"
            radii="300"
            variant="SurfaceVariant"
            fill="None"
            type="button"
            aria-label="Clear search"
            onClick={() => onChange('')}
          >
            <Icon size="100" src={Icons.Cross} />
          </IconButton>
        ) : undefined
      }
      maxLength={60}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // Popups ignore Escape while a field has the focus: the first one empties the search, the
        // next one closes the popup.
        if (value) onChange('');
        else event.currentTarget.blur();
      }}
    />
  );
}

export type GameKind = 'all' | 'play' | 'servers';

export function GameKindFilter(props: {
  value: GameKind;
  onChange: (value: GameKind) => void;
}): JSX.Element {
  const { value, onChange } = props;
  const kinds: { value: GameKind; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'play', label: 'Play together' },
    { value: 'servers', label: 'Game servers' },
  ];

  return (
    <Box gap="100" wrap="Wrap" role="group" aria-label="Show">
      {kinds.map((kind) => (
        <Chip
          key={kind.value}
          radii="Pill"
          variant={value === kind.value ? 'Primary' : 'SurfaceVariant'}
          aria-pressed={value === kind.value}
          onClick={() => onChange(kind.value)}
        >
          <Text size="T200">{kind.label}</Text>
        </Chip>
      ))}
    </Box>
  );
}

export function UploaderFilter(props: {
  uploaders: string[];
  me: string;
  value: string;
  onChange: (value: string) => void;
}): JSX.Element | null {
  const { uploaders, me, value, onChange } = props;
  if (uploaders.length < 2) return null;

  const orderedUploaders = [
    ...(uploaders.includes(me) ? [me] : []),
    ...uploaders.filter((uploader) => uploader !== me),
  ];

  return (
    <select
      aria-label="Uploaded by"
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      style={{
        padding: config.space.S200,
        borderRadius: config.radii.R300,
        background: color.SurfaceVariant.Container,
        color: color.SurfaceVariant.OnContainer,
        border: `${config.borderWidth.B300} solid ${color.SurfaceVariant.ContainerLine}`,
        width: '100%',
        maxWidth: toRem(260),
      }}
    >
      <option value="">Everyone&apos;s sounds</option>
      {orderedUploaders.map((uploader) => (
        <option key={uploader} value={uploader}>
          {uploader === me ? 'My sounds' : getMxIdLocalPart(uploader) ?? uploader}
        </option>
      ))}
    </select>
  );
}
