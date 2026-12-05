// Spear: the layout shared by the Games, Gallery, Bots and Soundboard pages, matching Explore
// Community: a dark column on the left (Cinny's PageNav, same width, header bar and divider) with
// the page title in the bar and the page's controls under it, and the page itself in the middle.
// On phones the title bar sits on top, then the controls, then the page.
import React, { ReactNode } from 'react';
import { Box, config, Icon, IconSrc, Line, Scroll, Text, toRem } from 'folds';
import { Page, PageHeader, PageNav, PageNavContent, PageNavHeader } from '../../components/page';
import { ContainerColor } from '../../styles/ContainerColor.css';
import { ScreenSize, useScreenSizeContext } from '../../hooks/useScreenSize';

type SpearSidePageProps = {
  icon: IconSrc;
  title: string;
  /** What goes in the dark column under the title: a short description, filters, forms. */
  side: ReactNode;
  /** The page itself (tiles, lists). */
  children: ReactNode;
};

function TitleBar({ icon, title }: { icon: IconSrc; title: string }) {
  return (
    <Box grow="Yes" alignItems="Center" gap="200">
      <Icon size="400" src={icon} />
      <Text as="h1" size="H4" truncate>
        {title}
      </Text>
    </Box>
  );
}

export function SpearSidePage({ icon, title, side, children }: SpearSidePageProps) {
  const mobile = useScreenSizeContext() === ScreenSize.Mobile;
  const pad = config.space.S400;

  if (mobile) {
    return (
      <Page>
        <PageHeader>
          <TitleBar icon={icon} title={title} />
        </PageHeader>
        <Box grow="Yes">
          <Scroll hideTrack visibility="Hover">
            <Box direction="Column" gap="600" style={{ padding: pad, paddingBottom: toRem(100) }}>
              {side}
              {children}
            </Box>
          </Scroll>
        </Box>
      </Page>
    );
  }

  return (
    <Box grow="Yes" className={ContainerColor({ variant: 'Background' })}>
      <PageNav>
        <PageNavHeader>
          <TitleBar icon={icon} title={title} />
        </PageNavHeader>
        <PageNavContent>
          {/* PageNavContent pads the left and top only; give the right side the same room. */}
          <Box direction="Column" style={{ padding: `${config.space.S200} ${config.space.S300} 0 ${config.space.S100}` }}>
            {side}
          </Box>
        </PageNavContent>
      </PageNav>
      <Line variant="Background" size="300" direction="Vertical" />
      <Page>
        <Box grow="Yes">
          <Scroll hideTrack visibility="Hover">
            <Box direction="Column" style={{ padding: pad, paddingBottom: toRem(100) }}>
              {children}
            </Box>
          </Scroll>
        </Box>
      </Page>
    </Box>
  );
}
