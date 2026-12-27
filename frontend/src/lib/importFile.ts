/** What a workspace import's file input accepts. iOS turns the list into system
 *  file types and greys out a `.json` it gave another one (#689):
 *  `application/octet-stream` is its generic type, every document has it. Don't
 *  drop the list instead: Safari would offer the photos and the camera first.
 *  The content is checked once the file is chosen. */
export const IMPORT_ACCEPT = "application/json,.json,application/octet-stream";
