:source G #48 + q ;
:limit G #18 + q ;
:pos G #20 + q ;

:decimal
 !n G #400 + !p
 (
  @p #1 - !p
  @n #a % #30 + @p c
  @n #a / !n @n
 )
 #2 @p G #400 + @p - send
;

:punctuate G #400 + c #2 G #400 + #1 send ;

:fail
 !e #1 !l #1 !c source !p source pos + !z
 (
  @p @z L [
   @p b #a = [ @l #1 + !l #1 !c | @c #1 + !c ]
   @p #1 + !p #1
  | #0 ]
 )
 G #58 + q !a @a [
  @a !t ( @t b [ @t #1 + !t #1 | #0 ] ) #2 @a @t @a - send #3a punctuate
 ]
 @l decimal #3a punctuate @c decimal #20 punctuate @e decimal #a punctuate
 #1 die
;

:alloc
 #7 + #fffffffffffffff8 & !n G q !p
 @p @n + G #20000000 + L #0 = [ #1 fail ]
 @p @n + G s @p
;

:same
 !n !b !a
 (
  @n #8 L [
   (
    @n #0 = [ #1 R ]
    @a b @b b = #0 = [ #0 R ]
    @a #1 + !a @b #1 + !b @n #1 - !n
    #1
   )
  ]
  @a q @b q = #0 = [ #0 R ]
  @a #8 + !a @b #8 + !b @n #8 - !n
  #1
 )
;

:intern
 !n !p @p !a @p @n + !z #cbf29ce484222325 !h
 (
  @a @z L [
   @h @a b ^ #100000001b3 * !h @a #1 + !a #1
  | #0 ]
 )
 @h #1ffff & #3 < G #100000 + + !b @b q !a
 (
  @a [
   @a #8 - q @n = [ @p @a @n same [ @a R ] ]
   @a #20 - q !a #1
  | #0 ]
 )
 @n #21 + alloc #20 + !a
 @b q @a #20 - s @n @a #8 - s @a @b s
 @p @a @n copy @a
;

:out G #8 + q ;
:emit out D image #4000000 + #3 - L #0 = [ #2 fail ] !a @a v @a #4 + G #8 + s ;
:put out D image #4000000 + L #0 = [ #2 fail ] !a @a c @a #1 + G #8 + s ;
