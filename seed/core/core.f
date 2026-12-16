:rtend out image - ;

:container
 rtend !n @n alignpage !t
 image
 #feedfacf shaput #0100000c shaput #0 shaput #2 shaput
 #a shaput #248 shaput #200085 shaput #0 shaput
 #19 shaput #48 shaput #41505f5f shaput #455a4547 shaput
 #4f52 shaput #0 shaput #0 shaput #0 shaput
 #0 shaput #1 shaput #20 +
 #19 shaput #98 shaput #45545f5f shaput #5458 shaput #0 shaput #0 shaput
 #0 shaput #1 shaput @t shaput #0 shaput
 #0 shaput #0 shaput @t shaput #0 shaput
 #5 shaput #5 shaput #1 shaput #0 shaput
 #65745f5f shaput #7478 shaput #0 shaput #0 shaput
 #45545f5f shaput #5458 shaput #0 shaput #0 shaput
 #400 shaput #1 shaput @n #400 - shaput #0 shaput
 #400 shaput #2 shaput #0 shaput #0 shaput
 #80000400 shaput #0 shaput #0 shaput #0 shaput
 #19 shaput #48 shaput #494c5f5f shaput #44454b4e shaput #5449 shaput #0 shaput
 @t shaput #1 shaput #4000 shaput #0 shaput
 @t shaput #0 shaput #10 shaput #0 shaput
 #1 shaput #1 shaput #0 shaput #0 shaput
 #80000022 shaput #30 shaput #28 +
 #2 shaput #18 shaput @t shaput #0 shaput @t shaput #10 shaput
 #b shaput #50 shaput #48 +
 #e shaput #20 shaput #c shaput #7273752f shaput
 #62696c2f shaput #6c79642f shaput #64 shaput #0 shaput
 #c shaput #38 shaput #18 shaput #2 shaput #10000 shaput #10000 shaput
 #7273752f shaput #62696c2f shaput #62696c2f shaput #74737953 shaput
 #422e6d65 shaput #6c79642e shaput #6269 shaput #0 shaput
 #80000028 shaput #18 shaput #400 shaput #0 shaput #0 shaput #0 shaput
 #32 shaput #18 shaput #1 shaput #d0000 shaput #d0000 shaput #0 shaput P
 @t #10 + seal
;

:main
 G #8000000 + G s image #400 + G #8 + s
 loadfiles #0 usefile genbegin parse genend
 #1 image container send
;
