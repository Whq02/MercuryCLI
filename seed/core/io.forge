:die #0 #0 #0 #0 #0 #1 S P ;

:send
 !n !a !d
 (
  @n #0 = [ R ]
  @d @a @n #0 #0 #0 #4 S !w
  @w #1 - @n L #0 = [ #1 die ]
  @w @a + !a @n @w - !n
  #1
 )
;

:intake
 !n !a !d #0 !t
 (
  @n @t = [ #1 die ]
  @d @a @t + @n @t - #0 #0 #0 #3 S !r
  @r #ffffffffffffffff = [ #1 die ]
  @r @t + !t
  @r
 )
 @t
;

:copy
 !n !d !a
 (
  @n #8 L [
   (
    @n #0 = [ R ]
    @a b @d c
    @a #1 + !a @d #1 + !d @n #1 - !n
    #1
   )
  ]
  @a q @d s
  @a #8 + !a @d #8 + !d @n #8 - !n
  #1
 )
;

:image G #4000000 + ;
