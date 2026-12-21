#include "third_party/blink/renderer/core/dom/hydra_spelling.h"

#include "third_party/blink/renderer/core/context_features/context_feature_settings.h"
#include "third_party/blink/renderer/core/dom/document.h"
#include "third_party/blink/renderer/core/dom/range.h"
#include "third_party/blink/renderer/core/dom/text.h"
#include "third_party/blink/renderer/core/dom/tree_scope.h"
#include "third_party/blink/renderer/core/editing/position_with_affinity.h"
#include "third_party/blink/renderer/core/html/forms/html_text_area_element.h"
#include "third_party/blink/renderer/core/html/forms/text_control_inner_elements.h"
#include "third_party/blink/renderer/core/layout/hit_test_result.h"
#include "third_party/blink/renderer/core/editing/ephemeral_range.h"
#include "third_party/blink/renderer/core/editing/markers/document_marker_controller.h"
#include "third_party/blink/renderer/core/editing/position.h"

namespace blink {
namespace {
// Hydra's own pages: the shell, and agent conversations (chrome://hydra-agent).
bool IsHydraPage(const Document& document) {
  return document.Url().ProtocolIs("chrome") &&
         (document.Url().Host() == "webui-browser" ||
          document.Url().Host() == "hydra-agent");
}
}  // namespace
void HydraSpelling::EnableForHydraPages(Document& document) {
  if (!IsHydraPage(document) || !document.GetExecutionContext())
    return;
  ContextFeatureSettings::From(
      document.GetExecutionContext(),
      ContextFeatureSettings::CreationMode::kCreateIfNotExists)
      ->EnableHydraSpelling();
}
bool HydraSpelling::hydraHasSpellingMarker(Document& document, Range* range) {
  // Never expose internal markers to embedded websites or another document.
  if (!IsHydraPage(document) || !range ||
      &range->OwnerDocument() != &document || range->collapsed() ||
      !range->startContainer()->isConnected() ||
      !range->endContainer()->isConnected())
    return false;
  const auto start = ToPositionInFlatTree(range->StartPosition());
  const auto end = ToPositionInFlatTree(range->EndPosition());
  if (start.IsNull() || end.IsNull() || !(start < end))
    return false;
  const EphemeralRangeInFlatTree flat_range(start, end);
  return !document.Markers()
              .MarkersIntersectingRange(flat_range,
                                        DocumentMarker::MarkerTypes::Spelling())
              .empty();
}
Vector<unsigned> HydraSpelling::hydraTextAreaSpellingAtPoint(
    Document& document, HTMLTextAreaElement* element, double x, double y) {
  if (!IsHydraPage(document) || !element ||
      &element->GetDocument() != &document || !element->isConnected())
    return {};
  const auto hit = HitTestInDocument(&document, x, y);
  const auto position = hit.GetPosition().GetPosition();
  if (position.IsNull())
    return {};
  auto* text = DynamicTo<Text>(position.AnchorNode());
  auto* editor = element->InnerEditorElement();
  if (!text || !editor || !editor->contains(text))
    return {};
  const unsigned offset = position.ComputeOffsetInContainerNode();
  for (const auto& marker : document.Markers().MarkersFor(
           *text, DocumentMarker::MarkerTypes::Spelling())) {
    if (offset < marker->StartOffset() || offset >= marker->EndOffset())
      continue;
    return {element->IndexForPosition(Position(text, marker->StartOffset())),
            element->IndexForPosition(Position(text, marker->EndOffset()))};
  }
  return {};
}
}  // namespace blink
