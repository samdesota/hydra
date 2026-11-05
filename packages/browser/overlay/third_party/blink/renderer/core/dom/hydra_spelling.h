#ifndef THIRD_PARTY_BLINK_RENDERER_CORE_DOM_HYDRA_SPELLING_H_
#define THIRD_PARTY_BLINK_RENDERER_CORE_DOM_HYDRA_SPELLING_H_

#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "third_party/blink/renderer/platform/wtf/vector.h"

namespace blink {
class Document;
class Range;
class HTMLTextAreaElement;
class CORE_EXPORT HydraSpelling {
  STATIC_ONLY(HydraSpelling);
 public:
  static bool hydraHasSpellingMarker(Document&, Range*);
  static Vector<unsigned> hydraTextAreaSpellingAtPoint(Document&, HTMLTextAreaElement*, double, double);
};
}  // namespace blink
#endif
