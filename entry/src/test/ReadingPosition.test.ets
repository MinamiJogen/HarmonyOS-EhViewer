import { describe, expect, it } from '@ohos/hypium';
import { decodePosition, sharedGalleryUrl } from '../main/ets/navigation/WorkspacePolicy';

export default function readingPositionTest() {
  describe('ReadingPosition', () => {
    const url = 'https://e-hentai.org/g/42/012345abcd/';
    it('stripsSharedSearchParametersAndRejectsLookalikeHosts', 0, () => {
      expect(sharedGalleryUrl(url + '?f_search=private#section')).assertEqual(url);
      expect(sharedGalleryUrl('https://e-hentai.org.example/g/42/012345abcd/')).assertEqual('');
    });
    it('acceptsOnlyCanonicalGalleryLinksAndOneBasedPages', 0, () => {
      const position = decodePosition('{"url":"' + url + '","page":3}');
      expect(position?.url).assertEqual(url);
      expect(position?.page).assertEqual(3);
      expect(decodePosition('{"url":"' + url + '?key=sample","page":3}') === undefined).assertTrue();
      expect(decodePosition('{"url":"' + url + '","page":0}') === undefined).assertTrue();
    });
  });
}
