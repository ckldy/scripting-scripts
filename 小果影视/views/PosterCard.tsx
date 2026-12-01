import { Image, RoundedRectangle, Spacer, Text, VStack, ZStack, HStack } from "scripting"
import { appStore } from "../core/store"
import { streamProxy } from "../core/streamProxy"
import { coverUrlOf, displayTitle, totalEpisodeCountOf, type Drama } from "../core/types"

const loggedCoverErrors = new Set<string>()

export interface PosterCardProps {
  drama: Drama
  blurred?: boolean
  badgeText?: string
  rank?: number
}

export function PosterCard({ drama, blurred = false, badgeText, rank }: PosterCardProps) {
  const sourceId = drama.source || drama.id.split(":")[0]
  const cover = streamProxy.imageUrlFor(coverUrlOf(drama), sourceId)
  const title = displayTitle(drama)
  const totalEp = totalEpisodeCountOf(drama)
  const subtext = (badgeText ?? drama.remark ?? drama.badge ?? "").trim() || (totalEp ? `共 ${totalEp} 集` : "\u00A0")

  const coverContent = cover ? (
    <Image
      imageUrl={cover}
      resizable={true}
      aspectRatio={{ contentMode: "fill" }}
      blur={blurred ? 18 : 0}
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      onError={(err) => {
        if (!loggedCoverErrors.has(cover)) {
          loggedCoverErrors.add(cover)
          appStore.addDiagnostic("warn", drama.source || "cover", `封面加载失败: ${err} (${cover.slice(0, 120)})`)
        }
      }}
      placeholder={
        <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="secondarySystemFill">
          <Image systemName="film" foregroundStyle="tertiaryLabel" />
        </VStack>
      }
    />
  ) : (
    <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="secondarySystemFill">
      <Image systemName="film" font={26} foregroundStyle="secondaryLabel" />
    </VStack>
  )

  return (
    <VStack alignment="leading" spacing={6} frame={{ maxWidth: "infinity", alignment: "topLeading" }}>
      <RoundedRectangle
        cornerRadius={10}
        foregroundStyle="secondarySystemFill"
        aspectRatio={{ value: 3 / 4, contentMode: "fit" }}
        overlay={
          <ZStack
            alignment="topLeading"
            frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
            clipped={true}
            clipShape={{ type: "rect", cornerRadius: 10 }}
          >
            {coverContent}

            {rank != null ? (
              <VStack padding={{ top: 6, leading: 6 }}>
                <Text
                  font={11}
                  bold
                  foregroundStyle="white"
                  padding={{ horizontal: 6, vertical: 2 }}
                  background={{
                    style: rank <= 3 ? "systemRed" : "black",
                    shape: { type: "rect", cornerRadius: 6 },
                  }}
                >
                  {`#${rank}`}
                </Text>
              </VStack>
            ) : null}

            {blurred ? (
              <VStack
                alignment="center"
                frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
              >
                <Spacer />
                <HStack>
                  <Spacer />
                  <Text
                    font={11}
                    bold
                    foregroundStyle="white"
                    padding={{ horizontal: 8, vertical: 4 }}
                    background={{ style: "black", shape: "capsule" }}
                    opacity={0.78}
                  >
                    已模糊
                  </Text>
                  <Spacer />
                </HStack>
                <Spacer />
              </VStack>
            ) : null}
          </ZStack>
        }
        clipped={true}
        clipShape={{ type: "rect", cornerRadius: 10 }}
      />

      <Text
        font={13}
        fontWeight="medium"
        lineLimit={{ min: 2, max: 2, reservesSpace: true }}
        multilineTextAlignment="leading"
        foregroundStyle="label"
        frame={{ maxWidth: "infinity", alignment: "topLeading" }}
      >
        {title}
      </Text>

      <Text
        font={11}
        lineLimit={1}
        foregroundStyle="secondaryLabel"
        frame={{ maxWidth: "infinity", alignment: "leading" }}
      >
        {subtext}
      </Text>
    </VStack>
  )
}
