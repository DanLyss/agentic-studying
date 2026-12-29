import { useParamsCourse } from "../../lib/use-hash-route.ts";
import type { SlideOf } from "./types.ts";

const media = (course: string, name: string) => `/api/study/courses/${course}/media/${name}`;

/** Страница презентации лектора без изменений. */
export function PageSlide({ slide }: { slide: SlideOf<"page"> }) {
  const course = useParamsCourse();
  return <img src={media(course, slide.image)} alt={slide.text || slide.title} className="w-full rounded-lg" />;
}

export function VideoSlide({ slide }: { slide: SlideOf<"video"> }) {
  const course = useParamsCourse();
  const src = `${media(course, slide.video)}#t=${slide.from}${slide.to ? `,${slide.to}` : ""}`;
  // biome-ignore lint/a11y/useMediaCaption: запись лекции без субтитров
  return <video key={src} src={src} controls preload="metadata" className="w-full rounded-lg bg-black" />;
}
