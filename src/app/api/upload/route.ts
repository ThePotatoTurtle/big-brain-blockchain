import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";

const extensions = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
  ["image/gif", "gif"], ["image/heic", "heic"], ["image/heif", "heif"],
  ["image/avif", "avif"], ["image/bmp", "bmp"], ["image/tiff", "tiff"],
  ["application/pdf", "pdf"],
]);

export async function POST(request: NextRequest) {
  const formData = await request.formData().catch(() => null);
  const files = formData?.getAll("files") ?? [];
  if (!files.length || !files.every((file): file is File =>
    typeof file !== "string" && file.size > 0 && extensions.has(file.type)
  )) {
    return NextResponse.json({ error: "Choose an image or PDF" }, { status: 400 });
  }
  if (files.some((file) => file.size > 25 * 1024 * 1024)) {
    return NextResponse.json({ error: "File too large (max 25MB)" }, { status: 400 });
  }

  try {
    const uploaded = await Promise.all(
      files.map(async (file) => {
        const unique = `${crypto.randomUUID()}.${extensions.get(file.type)}`;
        const blob = await put(unique, file, {
          access: "public",
          contentType: file.type,
        });
        return {
          fileUrl: blob.url,
          fileName: file.name || unique,
        };
      })
    );

    return NextResponse.json({ files: uploaded });
  } catch (error) {
    console.error("Failed to upload files:", error instanceof Error ? error.name : "unknown");
    return NextResponse.json(
      { error: "Failed to upload files" },
      { status: 500 }
    );
  }
}
