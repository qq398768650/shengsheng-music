package cn.toside.music.mobile.utils;

import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * BSDIFF40 补丁应用器（纯 Java 实现，避免额外 NDK 模块）。
 *
 * 文件格式：magic "BSDIFF40" + 3 个 8 字节小端整数（ctrl 块长度、diff 块长度、新文件大小），
 * 之后紧接三段 bzip2 数据：ctrl / diff / extra。
 *
 * 应用逻辑来自 bsdiff 的 bspatch.c：循环读取 ctrl 三元组 (x, y, z)，
 * 先从 diff 读 x 字节叠加到旧文件对应位置，再从 extra 读 y 字节直接写入，
 * 最后旧文件指针跳过 z 字节。
 */
public final class BsPatch {
  private static final int HEADER_SIZE = 32;

  private BsPatch() {}

  /**
   * bsdiff 的 offtin：低 7 字节存数值、最高字节的 bit7 是符号位。
   * 不能按完整 64 位有符号 long 读，否则 `-20713719` 这种负数会被读成
   * `-(2^63 + 20713719)`，旧文件指针直接飞掉。
   */
  private static long readLong(byte[] buf, int off) {
    long value = buf[off + 7] & 0x7FL;
    for (int i = 6; i >= 0; i--) {
      value = (value << 8) | (buf[off + i] & 0xFFL);
    }
    return (buf[off + 7] & 0x80) != 0 ? -value : value;
  }

  private static byte[] readFile(File file) throws IOException {
    long length = file.length();
    if (length > Integer.MAX_VALUE) throw new IOException("文件过大: " + length);
    byte[] data = new byte[(int) length];
    try (FileInputStream in = new FileInputStream(file)) {
      int offset = 0;
      while (offset < data.length) {
        int read = in.read(data, offset, data.length - offset);
        if (read < 0) throw new IOException("文件读取不完整");
        offset += read;
      }
    }
    return data;
  }

  private static DataInputStream bzip2(byte[] src) throws IOException {
    return new DataInputStream(new BZip2CompressorInputStream(new ByteArrayInputStream(src)));
  }

  /**
   * @param oldFile   当前安装的 APK
   * @param patchFile 下载到的增量包
   * @param newFile   输出的完整新 APK
   */
  public static void patch(File oldFile, File patchFile, File newFile) throws IOException {
    if (!oldFile.isFile()) throw new IOException("旧 APK 不存在: " + oldFile);
    if (!patchFile.isFile()) throw new IOException("补丁不存在: " + patchFile);

    byte[] patchData = readFile(patchFile);
    if (patchData.length < HEADER_SIZE) throw new IOException("补丁文件过小");
    if (!"BSDIFF40".equals(new String(patchData, 0, 8, StandardCharsets.US_ASCII))) {
      throw new IOException("补丁格式不正确");
    }

    long ctrlLen = readLong(patchData, 8);
    long diffLen = readLong(patchData, 16);
    long newSize = readLong(patchData, 24);
    if (ctrlLen < 0 || diffLen < 0 || newSize < 0 || newSize > Integer.MAX_VALUE) {
      throw new IOException("补丁头信息异常");
    }

    long ctrlStart = HEADER_SIZE;
    long diffStart = ctrlStart + ctrlLen;
    long extraStart = diffStart + diffLen;
    if (extraStart > patchData.length) throw new IOException("补丁数据被截断");

    byte[] ctrlBlock = new byte[(int) ctrlLen];
    System.arraycopy(patchData, (int) ctrlStart, ctrlBlock, 0, (int) ctrlLen);
    byte[] diffBlock = new byte[(int) diffLen];
    System.arraycopy(patchData, (int) diffStart, diffBlock, 0, (int) diffLen);
    byte[] extraBlock = new byte[(int) (patchData.length - extraStart)];
    System.arraycopy(patchData, (int) extraStart, extraBlock, 0, extraBlock.length);

    byte[] oldData = readFile(oldFile);
    int newLength = (int) newSize;
    byte[] newData = new byte[newLength];

    try (DataInputStream ctrl = bzip2(ctrlBlock);
         DataInputStream diff = bzip2(diffBlock);
         DataInputStream extra = bzip2(extraBlock)) {
      long oldPos = 0;
      long newPos = 0;
      byte[] buf = new byte[8];

      while (newPos < newLength) {
        ctrl.readFully(buf);
        long copyFromDiff = readLong(buf, 0);
        ctrl.readFully(buf);
        long copyFromExtra = readLong(buf, 0);
        ctrl.readFully(buf);
        long seekOld = readLong(buf, 0);

        if (copyFromDiff < 0 || copyFromExtra < 0 || newPos + copyFromDiff + copyFromExtra > newLength) {
          throw new IOException("补丁控制块异常");
        }

        if (copyFromDiff > 0) {
          int offset = (int) newPos;
          int count = (int) copyFromDiff;
          diff.readFully(newData, offset, count);
          for (int i = 0; i < count; i++) {
            long oldIndex = oldPos + i;
            int oldByte = (oldIndex >= 0 && oldIndex < oldData.length) ? (oldData[(int) oldIndex] & 0xFF) : 0;
            newData[offset + i] = (byte) ((newData[offset + i] & 0xFF) + oldByte);
          }
          newPos += copyFromDiff;
          oldPos += copyFromDiff;
        }

        if (copyFromExtra > 0) {
          extra.readFully(newData, (int) newPos, (int) copyFromExtra);
          newPos += copyFromExtra;
        }

        oldPos += seekOld;
      }
    }

    try (FileOutputStream out = new FileOutputStream(newFile)) {
      out.write(newData);
    }
  }
}
