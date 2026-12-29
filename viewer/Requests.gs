// Retired legacy deployment. No Drive, invitation or approval RPCs.
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Viewer')
    .setTitle('HuyStamp · Link retired')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}
