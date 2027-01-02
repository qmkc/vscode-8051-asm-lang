import * as vscode from 'vscode';

import { matchBlocks } from '../language/blockMatcher';
import { truncateAtEnd } from '../language/parsing';

export class BlockFoldingRangeProvider implements vscode.FoldingRangeProvider {
  provideFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] {
    return matchBlocks(truncateAtEnd(document.getText()).split('\n'))
      .matched.filter((block) => block.endLine > block.startLine)
      .map((block) => new vscode.FoldingRange(block.startLine, block.endLine));
  }
}
